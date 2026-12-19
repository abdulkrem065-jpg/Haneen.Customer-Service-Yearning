import { NoHallucinationGuard } from '../tools/no-hallucination-guard.js';
import { UnauthorizedDataAccessError } from '../data/errors.js';
import { AgentOrchestrator } from '../orchestrator.js';
import { GeminiAIProvider } from '../../infrastructure/ai/gemini/gemini-provider.js';
import { IAIProvider } from '../interfaces.js';
import { InMemoryConversationContext } from '../../infrastructure/data/memory-conversation-context.js';
import { SimpleToolRegistry } from '../mocks.js';
import { AgentPolicy } from '../types.js';
import { InMemorySessionStore, ConversationSession } from './session-store.js';
import { InMemoryLeadStore, DigitalServiceLead } from './lead-store.js';
import { ChatRateLimiter } from './rate-limiter.js';
import { AgentIdentityStore, AgentIdentityConfig } from './agent-identity.js';
import { HeaderMap } from '../../infrastructure/google-sheets/header-map.js';
import { SecureGoogleSheetsTransport } from '../../infrastructure/google-sheets/secure-transport.js';
import { GoogleServiceAccountAuth } from '../../infrastructure/google-sheets/auth.js';
import { IGoogleSheetsTransport } from '../../infrastructure/google-sheets/transport.js';
import { OrderCheckoutEngine } from '../orders/order-checkout-engine.js';
import { BusinessResolver } from '../orders/business-resolver.js';
import { sendDualAdminAlert } from '../orders/admin-notifier.js';
import { TelegramAdapter } from '../../infrastructure/channels/telegram-adapter.js';
import { ProductMapper, DeliveryConfigurationMapper, PaymentMethodMapper } from '../../infrastructure/google-sheets/domain-mappers.js';
import { Product, DeliveryConfiguration, PaymentMethod } from '../data/domain.js';

export const CANONICAL_SPREADSHEET_ID = '1b8x4Ub263-Yxbs8_ypjTWrV1_sgM9gLoE3gRx8U2mLo';
export const CANONICAL_TENANT_ID = 'tnt-41f0d530';
export const CANONICAL_STORE_ID = 'str-2c6ad81f';
export const CANONICAL_AGENT_ID = 'agt-c93183d5';
export const CANONICAL_CURRENCY = 'YER';

class SafeLogger {
  info(message: string, meta?: Record<string, unknown>): void {
    console.log(`[HaneenService] INFO: ${message}`, meta ? JSON.stringify(meta) : '');
  }
  warn(message: string, meta?: Record<string, unknown>): void {
    console.warn(`[HaneenService] WARN: ${message}`, meta ? JSON.stringify(meta) : '');
  }
  error(message: string, meta?: Record<string, unknown>): void {
    console.error(`[HaneenService] ERROR: ${message}`, meta ? JSON.stringify(meta) : '');
  }
  debug(message: string, meta?: Record<string, unknown>): void {}
}

export interface ChatRequestPayload {
  message: string;
  conversationId?: string;
  clientTenantId?: string;
  clientStoreId?: string;
  clientAgentId?: string;
  clientIp?: string;
  leadConfirmation?: {
    userConfirmed: boolean;
    name: string;
    phone: string;
    serviceType: string;
    email?: string;
  };
}

export interface ChatResponsePayload {
  conversationId: string;
  message: string;
  status: 'ACTIVE' | 'REQUIRES_HUMAN' | 'CLOSED' | 'REQUEST_CONTACT';
  handoffState?: {
    reason: string;
    requestedAt: Date;
  };
  leadState?: {
    leadId?: string;
    userConfirmed: boolean;
    status: 'PENDING' | 'CONFIRMED';
  };
  timestamp: Date;
}

export interface IHaneenService {
  processMessage(payload: ChatRequestPayload): Promise<ChatResponsePayload>;
}

export class HaneenService implements IHaneenService {
  private logger = new SafeLogger();
  private sessionStore: InMemorySessionStore;
  private leadStore: InMemoryLeadStore;
  private rateLimiter: ChatRateLimiter;
  private identityStore: AgentIdentityStore;
  private cachedPolicy: { policy: AgentPolicy; loadedAt: number } | null = null;
  private cachedCatalog: { products: Product[]; loadedAt: number } | null = null;
  private cachedDeliveryConfig: { config: DeliveryConfiguration | null; loadedAt: number } | null = null;
  private cachedPaymentMethods: { methods: PaymentMethod[]; loadedAt: number } | null = null;
  private mockOrchestratorForTesting: AgentOrchestrator | null = null;

  private aiTimeoutMs: number;
  private sheetsTransport: IGoogleSheetsTransport | null = null;
  private aiProvider: IAIProvider | null = null;

  constructor(
    sessionStore?: InMemorySessionStore,
    leadStore?: InMemoryLeadStore,
    rateLimiter?: ChatRateLimiter,
    options?: { aiTimeoutMs?: number; identityStore?: AgentIdentityStore; sheetsTransport?: IGoogleSheetsTransport; aiProvider?: IAIProvider }
  ) {
    this.sessionStore = sessionStore || new InMemorySessionStore();
    this.leadStore = leadStore || new InMemoryLeadStore();
    this.rateLimiter = rateLimiter || new ChatRateLimiter({ maxRequests: 30, windowMs: 60000 });
    this.identityStore = options?.identityStore || AgentIdentityStore.getInstance();
    this.aiTimeoutMs = options?.aiTimeoutMs ?? 45000;
    this.sheetsTransport = options?.sheetsTransport || null;
    this.aiProvider = options?.aiProvider || null;
  }

  public invalidatePolicyCache(): void {
    this.cachedPolicy = null;
  }

  public clearCache(): void {
    this.cachedPolicy = null;
    this.cachedCatalog = null;
    this.cachedDeliveryConfig = null;
    this.cachedPaymentMethods = null;
    this.logger.info('Cache cleared instantly via API / refresh');
  }

  public setMockOrchestrator(orchestrator: AgentOrchestrator): void {
    this.mockOrchestratorForTesting = orchestrator;
  }

  public getSessionStore(): InMemorySessionStore {
    return this.sessionStore;
  }

  public getLeadStore(): InMemoryLeadStore {
    return this.leadStore;
  }

  public getIdentityStore(): AgentIdentityStore {
    return this.identityStore;
  }

  private getSheetsTransport(): IGoogleSheetsTransport | null {
    if (this.sheetsTransport) return this.sheetsTransport;
    const clientEmail = process.env.GOOGLE_SHEETS_CLIENT_EMAIL;
    const privateKey = process.env.GOOGLE_SHEETS_PRIVATE_KEY;
    const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID || process.env.GOOGLE_SHEETS_ID;

    if (clientEmail && privateKey && spreadsheetId === CANONICAL_SPREADSHEET_ID) {
      try {
        const auth = new GoogleServiceAccountAuth({ clientEmail, privateKey, spreadsheetId });
        this.sheetsTransport = new SecureGoogleSheetsTransport(auth, { spreadsheetId });
        return this.sheetsTransport;
      } catch (err) {
        return null;
      }
    }
    return null;
  }

  private async logConversationToSheets(conversationId: string, status: string, userText: string, replyText: string): Promise<void> {
    try {
      const transport = this.getSheetsTransport();
      if (!transport) return;
      const nowIso = new Date().toISOString();
      const channel = conversationId.startsWith('tg_') ? 'TELEGRAM' : conversationId.startsWith('wa_') ? 'WHATSAPP' : 'WEB';
      await transport.addRow('conversations', [
        conversationId,
        CANONICAL_TENANT_ID,
        CANONICAL_STORE_ID,
        'cst-web-customer',
        CANONICAL_AGENT_ID,
        channel,
        status,
        nowIso,
        nowIso,
        userText,
        replyText
      ]);
    } catch (err) {
      // Non-blocking logging error
    }
  }

  public async logErrorToSheets(source: string, errorMessage: string, conversationId = '', severity = 'ERROR'): Promise<void> {
    try {
      const transport = this.getSheetsTransport();
      if (!transport) return;
      const errorId = `err-${Date.now()}`;
      const nowIso = new Date().toISOString();
      await transport.addRow('error_logs', [
        errorId,
        CANONICAL_TENANT_ID,
        CANONICAL_STORE_ID,
        source,
        errorMessage,
        conversationId,
        severity,
        nowIso
      ]);
    } catch (err) {
      // Non-blocking logging error
    }
  }

  public async logMissingProductDemand(productQuery: string, conversationId: string): Promise<void> {
    try {
      const transport = this.getSheetsTransport();
      if (!transport) return;
      const normQuery = productQuery.trim().toLowerCase();
      const rows = await transport.getRows('missing_products_demand').catch(() => []);
      const nowIso = new Date().toISOString();

      let targetRow: any = null;
      let targetRowNumber = -1;

      if (rows && rows.length > 1) {
        const h = new HeaderMap(rows[0].values, rows[0].values);
        for (let i = 1; i < rows.length; i++) {
          const rowVals = rows[i].values;
          const q = h.getValue(rowVals, 'productQuery');
          if (q && q.trim().toLowerCase() === normQuery) {
            targetRow = {
              id: h.getValue(rowVals, 'id'),
              requestCount: parseInt(h.getValue(rowVals, 'requestCount') || '1', 10),
              uniqueCustomersCount: parseInt(h.getValue(rowVals, 'uniqueCustomersCount') || '1', 10),
              lastCustomerIds: h.getValue(rowVals, 'lastCustomerIds') || '',
              firstRequestedAt: h.getValue(rowVals, 'firstRequestedAt') || nowIso,
              status: h.getValue(rowVals, 'status') || 'OPEN'
            };
            targetRowNumber = rows[i].rowNumber;
            break;
          }
        }
      }

      if (targetRow) {
        const reqCount = targetRow.requestCount + 1;
        const custIdsList = targetRow.lastCustomerIds ? targetRow.lastCustomerIds.split(',').map((s: string) => s.trim()).filter(Boolean) : [];
        if (!custIdsList.includes(conversationId)) {
          custIdsList.push(conversationId);
        }
        const uniqueCount = custIdsList.length;
        const firstReqTime = new Date(targetRow.firstRequestedAt).getTime();
        const lastReqTime = new Date(nowIso).getTime();
        const spanMs = lastReqTime - firstReqTime;

        let priority = 'LOW_MONTHLY';
        if (uniqueCount >= 2 && spanMs <= 24 * 60 * 60 * 1000) {
          priority = 'URGENT_DAILY';
        } else if (uniqueCount >= 2 && spanMs <= 7 * 24 * 60 * 60 * 1000) {
          priority = 'MEDIUM_WEEKLY';
        }

        const updatedValues = [
          targetRow.id,
          CANONICAL_TENANT_ID,
          CANONICAL_STORE_ID,
          productQuery,
          String(reqCount),
          String(uniqueCount),
          custIdsList.join(','),
          priority,
          targetRow.firstRequestedAt,
          nowIso,
          targetRow.status
        ];

        if (targetRowNumber > 0) {
          await transport.updateRow('missing_products_demand', targetRowNumber, updatedValues);
        }
      } else {
        const id = `miss-${Date.now()}`;
        const newValues = [
          id,
          CANONICAL_TENANT_ID,
          CANONICAL_STORE_ID,
          productQuery,
          '1',
          '1',
          conversationId,
          'LOW_MONTHLY',
          nowIso,
          nowIso,
          'OPEN'
        ];
        await transport.addRow('missing_products_demand', newValues);
      }
    } catch (err: any) {
      this.logger.warn('Failed to log missing product demand', { error: err.message });
    }
  }

  private async trackCustomerAndApplyLoyalty(session: ConversationSession, userText: string, conversationId: string): Promise<string | null> {
    try {
      const transport = this.getSheetsTransport();
      if (!transport) return null;

      const phone = session.customerPhone || (conversationId.startsWith('wa_') ? conversationId.replace(/^wa_/, '') : '');
      const name = session.customerName || (phone ? `عميل ${phone}` : 'عميل المتجر');
      if (!phone && !session.customerName && !conversationId.startsWith('wa_')) return null;

      const nowIso = new Date().toISOString();
      const rows = await transport.getRows('customers').catch(() => []);
      
      let custRowNumber = -1;
      let visitCount = 1;
      let customerId = `cust-${Date.now()}`;

      if (rows && rows.length > 1) {
        const h = new HeaderMap(rows[0].values, rows[0].values);
        for (let i = 1; i < rows.length; i++) {
          const rowVals = rows[i].values;
          const p = h.getValue(rowVals, 'phoneNumber');
          const n = h.getValue(rowVals, 'name');
          if ((phone && p === phone) || (session.customerName && n === session.customerName)) {
            custRowNumber = rows[i].rowNumber;
            customerId = h.getValue(rowVals, 'id') || customerId;
            visitCount = parseInt(h.getValue(rowVals, 'visitCount') || '0', 10) + 1;
            break;
          }
        }
      }

      if (custRowNumber > 0) {
        await transport.updateRow('customers', custRowNumber, [
          customerId,
          CANONICAL_TENANT_ID,
          CANONICAL_STORE_ID,
          session.customerName || name,
          phone || '',
          '',
          String(visitCount),
          nowIso,
          nowIso,
          nowIso
        ]);
      } else {
        await transport.addRow('customers', [
          customerId,
          CANONICAL_TENANT_ID,
          CANONICAL_STORE_ID,
          session.customerName || name,
          phone || '',
          '',
          '1',
          nowIso,
          nowIso,
          nowIso
        ]);
        visitCount = 1;
      }

      // Check loyalty rules
      const ruleRows = await transport.getRows('loyalty_rules').catch(() => []);
      if (ruleRows && ruleRows.length > 1) {
        const rh = new HeaderMap(ruleRows[0].values, ruleRows[0].values);
        let bestRule: any = null;

        for (let i = 1; i < ruleRows.length; i++) {
          const rVals = ruleRows[i].values;
          const active = rh.getValue(rVals, 'isActive')?.toUpperCase();
          if (active === 'TRUE' || active === '1' || active === 'YES') {
            const minVisits = parseInt(rh.getValue(rVals, 'minVisits') || '0', 10);
            const minOrders = parseInt(rh.getValue(rVals, 'minOrders') || '0', 10);
            if (visitCount >= minVisits) {
              bestRule = {
                tierName: rh.getValue(rVals, 'tierName') || 'REGULAR',
                discountPercent: parseFloat(rh.getValue(rVals, 'discountPercent') || '0'),
                freeDelivery: rh.getValue(rVals, 'freeDelivery')?.toUpperCase() === 'TRUE',
                welcomeMessage: rh.getValue(rVals, 'welcomeMessage')
              };
            }
          }
        }

        if (bestRule) {
          session.loyaltyTier = bestRule.tierName;
          session.discountPercent = bestRule.discountPercent;
          session.freeDelivery = bestRule.freeDelivery;

          if (bestRule.welcomeMessage && !session.welcomed) {
            session.welcomed = true;
            const greeting = bestRule.welcomeMessage.replace(/\{name\}/g, session.customerName || name);
            return greeting;
          }
        }
      }
    } catch (err: any) {
      this.logger.warn('Failed to track customer or apply loyalty', { error: err.message });
    }
    return null;
  }

  public async processMessage(payload: ChatRequestPayload): Promise<ChatResponsePayload> {
    const startTime = Date.now();
    const {
      message,
      conversationId: clientConvId,
      clientTenantId,
      clientStoreId,
      clientAgentId,
      clientIp = '127.0.0.1',
      leadConfirmation
    } = payload;

    // 1. Strict Trusted Context Verification & Override Protection
    if (clientTenantId && clientTenantId !== CANONICAL_TENANT_ID) {
      this.logger.warn('Tenant context override attempt rejected', { conversationId: clientConvId, clientTenantId });
      throw new UnauthorizedDataAccessError(`Tenant override attempt strictly rejected: ${clientTenantId}`);
    }

    if (clientStoreId && clientStoreId !== CANONICAL_STORE_ID) {
      this.logger.warn('Store context override attempt rejected', { conversationId: clientConvId, clientStoreId });
      throw new UnauthorizedDataAccessError(`Store override attempt strictly rejected: ${clientStoreId}`);
    }

    const conversationId = clientConvId || `conv-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    // 2. Validate Message & Apply Rate Limiter
    const rateCheckKey = `${clientIp}_${conversationId}`;
    const rateCheck = this.rateLimiter.validateAndRateLimit(message, rateCheckKey);
    if (!rateCheck.valid) {
      return {
        conversationId,
        message: rateCheck.errorMessage || 'عذراً، تعذر قبول الرسالة.',
        status: 'ACTIVE',
        timestamp: new Date()
      };
    }

    const userText = message.trim();

    // 3. Get or Initialize Session
    const session = this.sessionStore.getOrCreateSession(conversationId, {
      tenantId: CANONICAL_TENANT_ID,
      storeId: CANONICAL_STORE_ID,
      agentId: CANONICAL_AGENT_ID
    });

    this.logger.info('Processing message for conversation', {
      conversationId,
      context: {
        messageId: `msg-in-${Date.now()}`,
        tenantId: CANONICAL_TENANT_ID,
        storeId: CANONICAL_STORE_ID,
        agentId: CANONICAL_AGENT_ID,
        conversationId,
        customerId: 'cst-web-customer',
        channel: 'WEB',
        timestamp: new Date().toISOString()
      }
    });

    // Record incoming user message
    this.sessionStore.addMessage(conversationId, {
      id: `msg-in-${Date.now()}`,
      text: userText,
      sender: 'USER',
      timestamp: new Date()
    });

    // Get current Agent Identity Configuration
    const agentIdentity = this.identityStore.getIdentity();

    // 4. Digital Service Lead Handling
    let leadResponse: { leadId?: string; userConfirmed: boolean; status: 'PENDING' | 'CONFIRMED' } | undefined;
    if (leadConfirmation) {
      if (leadConfirmation.userConfirmed) {
        const recorded = this.leadStore.recordLead({
          conversationId,
          tenantId: CANONICAL_TENANT_ID,
          storeId: CANONICAL_STORE_ID,
          name: leadConfirmation.name,
          phone: leadConfirmation.phone,
          serviceType: leadConfirmation.serviceType,
          email: leadConfirmation.email,
          userConfirmed: true
        });

        session.leadState = {
          name: leadConfirmation.name,
          phone: leadConfirmation.phone,
          serviceType: leadConfirmation.serviceType,
          email: leadConfirmation.email,
          userConfirmed: true,
          status: 'CONFIRMED'
        };
        this.sessionStore.updateSession(session);

        leadResponse = {
          leadId: recorded.id,
          userConfirmed: true,
          status: 'CONFIRMED'
        };

        const confirmMsg = `شاملاً الشكر والتقدير يا ${leadConfirmation.name}! تم تسجيل طلبك بنجاح لخدمة (${leadConfirmation.serviceType}). سيقوم فريق العمل بالتواصل معك قريباً على الرقم (${leadConfirmation.phone}).`;

        this.sessionStore.addMessage(conversationId, {
          id: `msg-out-${Date.now()}`,
          text: confirmMsg,
          sender: 'AGENT',
          timestamp: new Date()
        });

        this.logger.info('Digital service lead confirmed and recorded', {
          conversationId,
          leadId: recorded.id,
          durationMs: Date.now() - startTime
        });

        await this.logConversationToSheets(conversationId, session.status, userText, confirmMsg);

        return {
          conversationId,
          message: confirmMsg,
          status: session.status,
          leadState: leadResponse,
          timestamp: new Date()
        };
      } else {
        leadResponse = {
          userConfirmed: false,
          status: 'PENDING'
        };
      }
    }

    // Fast-Path Greetings (<200ms without calling Gemini)
    const fastText = userText.trim().toLowerCase();
    const normFast = BusinessResolver.normalizeArabic(fastText);
    const isGreeting = (
      normFast.includes('السلام عليكم') ||
      normFast.includes('مرحباً') ||
      normFast.includes('مرحبا') ||
      normFast.includes('اهلا') ||
      normFast.includes('أهلاً') ||
      normFast.includes('هلا') ||
      normFast.includes('صباح الخير') ||
      normFast.includes('مساء الخير') ||
      normFast.includes('مساكم الله') ||
      normFast.includes('كيف حالك') ||
      normFast.includes('السلام') ||
      normFast === 'hi' ||
      normFast === 'hello' ||
      normFast === 'مرحبا'
    );

    if (isGreeting) {
      const reply = `وعليكم السلام ورحمة الله وبركاته! أهلاً بك في متجر الذيباني. أنا ${agentIdentity.displayName}، كيف يمكنني مساعدتك اليوم؟ (يمكنك طلب المنتجات، الاستعلام عن الأسعار، أو إرسال موقع التوصيل).`;
      this.sessionStore.addMessage(conversationId, {
        id: `msg-out-${Date.now()}`,
        text: reply,
        sender: 'AGENT',
        timestamp: new Date()
      });
      await this.logConversationToSheets(conversationId, session.status, userText, reply);
      return {
        conversationId,
        message: reply,
        status: session.status,
        timestamp: new Date()
      };
    }

    // Fast-Path Balance & Account Inquiry Check
    const isBalanceQuery = (
      normFast.includes('حسابي') ||
      normFast.includes('مديونيتي') ||
      normFast.includes('رصيدي') ||
      normFast.includes('كم علي') ||
      normFast.includes('كشف حساب') ||
      normFast.includes('الرصيد')
    );

    const isContactSubmission = userText.startsWith('__CONTACT__:');
    let contactPhoneVal: string | undefined;
    if (isContactSubmission) {
      contactPhoneVal = userText.replace('__CONTACT__:', '').trim();
    }

    if (isBalanceQuery || isContactSubmission || (conversationId.startsWith('tg_') && isBalanceQuery)) {
      const chatId = conversationId.replace(/^tg_/, '');
      const balResult = await this.handleCustomerBalanceQuery(chatId, userText, contactPhoneVal);
      if (balResult) {
        this.sessionStore.addMessage(conversationId, {
          id: `msg-out-${Date.now()}`,
          text: balResult.message,
          sender: 'AGENT',
          timestamp: new Date()
        });
        await this.logConversationToSheets(conversationId, session.status, userText, balResult.message);
        return {
          conversationId,
          message: balResult.message,
          status: balResult.status === 'REQUEST_CONTACT' ? 'REQUEST_CONTACT' : session.status,
          timestamp: new Date()
        };
      }
    }

    // Fast-Path Store Info Replies (<200ms without calling Gemini)
    const isHoursQuery = normFast.includes('ساعات العمل') || normFast.includes('متى تفتح') || normFast.includes('اوقات الدوام') || normFast.includes('الدوام') || normFast.includes('متى تقفل') || normFast.includes('مواعيد');
    const isLocationQuery = normFast.includes('وين موقعكم') || normFast.includes('وين مكانكم') || normFast.includes('عنوانكم') || normFast.includes('فين المحل') || normFast.includes('موقع المتجر') || normFast.includes('عنوان المتجر');
    const isDeliveryQuery = normFast.includes('كم التوصيل') || normFast.includes('رسوم التوصيل') || normFast.includes('وين توصلون') || normFast.includes('مناطق التوصيل') || normFast.includes('هل توصلون') || normFast.includes('التوصيل');
    const isPaymentQuery = normFast.includes('طرق الدفع') || normFast.includes('كيف ادفع') || normFast.includes('وسائل الدفع') || normFast.includes('طريقة الدفع');

    if (isHoursQuery || isLocationQuery || isDeliveryQuery || isPaymentQuery) {
      const policy = await this.getLiveKnowledgePolicy();
      const persona = policy.persona;
      let reply = '';
      if (isHoursQuery) {
        const match = persona.match(/ساعات العمل:\s*([^\n-]+)/);
        reply = match ? `ساعات العمل في متجر الذيباني: ${match[1].trim()}` : 'ساعات العمل: يومياً من الساعة 8 صباحاً حتى 11 مساءً.';
      } else if (isLocationQuery) {
        const match = persona.match(/موقع المتجر:\s*([^\n-]+)/);
        reply = match ? `موقع متجر الذيباني: ${match[1].trim()}` : 'موقع المتجر: صنعاء، اليمن.';
      } else if (isDeliveryQuery) {
        const match = persona.match(/رسوم وخيارات التوصيل:\s*([^\n-]+)/);
        reply = match ? `خدمة التوصيل في متجر الذيباني: ${match[1].trim()}` : 'التوصيل متاح لجميع مناطق صنعاء مقابل رسوم التوصيل المعتمدة.';
      } else if (isPaymentQuery) {
        const match = persona.match(/طرق الدفع المفعلة:\s*([^\n-]+)/);
        reply = match ? `طرق الدفع المتاحة في متجر الذيباني: ${match[1].trim()}` : 'طرق الدفع المتاحة: كاش عند الاستلام والمحافظ الإلكترونية.';
      }

      if (reply) {
        this.sessionStore.addMessage(conversationId, {
          id: `msg-out-${Date.now()}`,
          text: reply,
          sender: 'AGENT',
          timestamp: new Date()
        });
        await this.logConversationToSheets(conversationId, session.status, userText, reply);
        return {
          conversationId,
          message: reply,
          status: session.status,
          timestamp: new Date()
        };
      }
    }

    // 5. Human Handoff Check
    const isHumanRequest = (
      userText.includes('موظف بشري') ||
      userText.includes('موظفاً بشرياً') ||
      userText.includes('أريد موظف') ||
      userText.includes('التحدث مع موظف') ||
      userText.includes('كلم موظف') ||
      userText.includes('خدمة العملاء البشرية') ||
      userText.includes('تحويل لموظف')
    );

    if (isHumanRequest) {
      session.status = 'REQUIRES_HUMAN';

      let orderContext;
      if (session.checkoutState && session.checkoutState.cart.length > 0) {
        const subtotal = session.checkoutState.cart.reduce((s, i) => s + i.subtotal, 0);
        const fee = session.checkoutState.deliveryFee || 0;
        orderContext = {
          orderId: session.checkoutState.createdOrderId || session.activeOrderId,
          items: session.checkoutState.cart,
          subtotal,
          deliveryFee: fee,
          total: subtotal + fee,
          paymentMethod: session.checkoutState.paymentMethodName,
          deliveryAddress: session.checkoutState.deliveryAddress
        };
      }

      session.handoffState = {
        reason: 'طلب العميل التحدث مع موظف بشري',
        requestedAt: new Date(),
        ...(orderContext ? { orderContext } : {})
      };
      this.sessionStore.updateSession(session);

      const handoffAlert = `إشعار تحويل لدعم بشري (Human Handoff):
المحادثة: ${conversationId}
العميل: ${session.customerName || 'غير محدد'} (${session.customerPhone || 'بدون هاتف'})
سبب التحويل: طلب العميل التحدث مع موظف بشري
${orderContext ? `تفاصيل السلة والطلب:
- المنتجات: ${orderContext.items.map((i: any) => `${i.productName} (${i.quantity})`).join(', ')}
- المجموع: ${orderContext.subtotal} YER
- الإجمالي: ${orderContext.total} YER
- العنوان: ${orderContext.deliveryAddress || 'غير محدد'}
- الدفع: ${orderContext.paymentMethod || 'غير محدد'}` : 'لا توجد منتجات في السلة حالياً'}`;
      sendDualAdminAlert(handoffAlert).catch(() => {});

      const handoffMsg = 'تم تحويل طلبك للخدمة البشرية بنجاح. ستقوم خدمة العملاء بالمتابعة معك في أقرب وقت عبر وسائل التواصل المعتمدة للمتجر (واتساب/هاتف: 770493341).';

      this.sessionStore.addMessage(conversationId, {
        id: `msg-out-${Date.now()}`,
        text: handoffMsg,
        sender: 'AGENT',
        timestamp: new Date()
      });

      this.logger.info('Human handoff requested', { conversationId, durationMs: Date.now() - startTime });

      await this.logConversationToSheets(conversationId, session.status, userText, handoffMsg);

      return {
        conversationId,
        message: handoffMsg,
        status: 'REQUIRES_HUMAN',
        handoffState: session.handoffState,
        timestamp: new Date()
      };
    }

    // 5.5. Order Checkout Engine direct handler check
    const checkoutEngine = new OrderCheckoutEngine(
      () => this.fetchCatalogProducts(),
      () => this.fetchDeliveryConfiguration(),
      () => this.fetchPaymentMethods(),
      undefined,
      undefined,
      undefined,
      (query, convId) => this.logMissingProductDemand(query, convId)
    );
    const checkoutResult = await checkoutEngine.handleCheckoutMessage(userText, session, {
      tenantId: CANONICAL_TENANT_ID,
      storeId: CANONICAL_STORE_ID
    });

    if (checkoutResult) {
      this.sessionStore.addMessage(conversationId, {
        id: `msg-out-${Date.now()}`,
        text: checkoutResult,
        sender: 'AGENT',
        timestamp: new Date()
      });

      this.sessionStore.updateSession(session);
      await this.logConversationToSheets(conversationId, session.status, userText, checkoutResult);

      return {
        conversationId,
        message: checkoutResult,
        status: session.status,
        timestamp: new Date()
      };
    }

    // 6. Execute Orchestrator with Live Knowledge & Configuration-driven Agent Identity
    try {
      const orchestrator = await this.getOrchestrator();

      const incomingMessage = {
        id: `msg-in-${Date.now()}`,
        text: userText,
        context: {
          messageId: `msg-in-${Date.now()}`,
          tenantId: CANONICAL_TENANT_ID,
          storeId: CANONICAL_STORE_ID,
          agentId: CANONICAL_AGENT_ID,
          conversationId,
          customerId: 'cst-web-customer',
          channel: 'WEB',
          timestamp: new Date()
        }
      };

      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('AI response timed out')), this.aiTimeoutMs)
      );

      const orchestratorPromise = orchestrator.processMessage(incomingMessage);
      const outgoingMessage = await Promise.race([orchestratorPromise, timeoutPromise]);

      const agentText = outgoingMessage.text || `أهلاً بك! أنا ${agentIdentity.displayName} نسعد بخدمتك في متجر الذيباني.`;



      this.sessionStore.addMessage(conversationId, {
        id: outgoingMessage.messageId || `msg-out-${Date.now()}`,
        text: agentText,
        sender: 'AGENT',
        timestamp: new Date()
      });

      this.sessionStore.updateSession(session);

      this.logger.info('Processed chat message successfully', {
        conversationId,
        status: session.status,
        durationMs: Date.now() - startTime
      });

      await this.logConversationToSheets(conversationId, session.status, userText, agentText);

      return {
        conversationId,
        message: agentText,
        status: session.status,
        handoffState: session.handoffState,
        leadState: leadResponse,
        timestamp: new Date()
      };
    } catch (err: any) {
      const errMessage = err.message || String(err);
      let errorType = 'AI_PROCESSING_ERROR';
      if (errMessage.includes('429') || errMessage.includes('rate limit') || errMessage.includes('RESOURCE_EXHAUSTED')) {
        errorType = 'RATE_LIMIT_EXCEEDED';
      } else if (errMessage.includes('timed out') || errMessage.includes('timeout')) {
        errorType = 'AI_TIMEOUT';
      } else if (errMessage.includes('network') || errMessage.includes('fetch failed') || errMessage.includes('ECONNREFUSED') || errMessage.includes('ETIMEDOUT')) {
        errorType = 'NETWORK_ERROR';
      }

      const detailedLogMsg = `[${errorType}] ${errMessage}`;
      this.logger.error('Gemini or Orchestration processing failed', {
        conversationId,
        errorType,
        error: errMessage
      });
      await this.logErrorToSheets('HaneenService.processMessage', detailedLogMsg, conversationId, errorType === 'AI_TIMEOUT' ? 'WARN' : 'ERROR');

      let fallbackText = `عذراً، استغرق الرد وقتاً أطول من المعتاد. يرجى إعادة محاولة إرسال طلبك.`;
      try {
        const cachedProds = await this.fetchCatalogProducts();
        if (cachedProds && cachedProds.length > 0) {
          const topList = cachedProds.slice(0, 4).map(p => `- ${p.name}: ${p.price} YER`).join('\n');
          fallbackText = `عذراً، حدث بطء مؤقت في استجابة المساعد الذكي. يمكنك طلب منتجاتنا المتاحة مباشرة:\n${topList}\n\nاكتب اسم المنتج وسأقوم بتنفيذ طلبك فوراً.`;
        }
      } catch (fbErr) {
        fallbackText = `عذراً، الخدمة مشغولة حالياً. يرجى تزويدي بطلبك وسأقوم بتنفيذه مباشرة.`;
      }

      this.sessionStore.addMessage(conversationId, {
        id: `msg-out-${Date.now()}`,
        text: fallbackText,
        sender: 'AGENT',
        timestamp: new Date()
      });

      await this.logConversationToSheets(conversationId, session.status, userText, fallbackText);

      return {
        conversationId,
        message: fallbackText,
        status: session.status,
        timestamp: new Date()
      };
    }
  }

  private async getOrchestrator(): Promise<AgentOrchestrator> {
    if (this.mockOrchestratorForTesting) {
      return this.mockOrchestratorForTesting;
    }

    const policy = await this.getLiveKnowledgePolicy();

    const aiProvider = this.aiProvider || new GeminiAIProvider({
      apiKey: process.env.GEMINI_API_KEY || 'MOCK_KEY',
      isMockMode: !process.env.GEMINI_API_KEY
    });

    const conversationContext = new InMemoryConversationContext();
    const toolRegistry = new SimpleToolRegistry();

    return new AgentOrchestrator(
      this.logger,
      aiProvider,
      conversationContext,
      toolRegistry,
      policy
    );
  }

  public async getLiveKnowledgePolicy(): Promise<AgentPolicy> {
    const now = Date.now();
    if (this.cachedPolicy && (now - this.cachedPolicy.loadedAt) < 180000) {
      return this.cachedPolicy.policy;
    }

    const identity = this.identityStore.getIdentity();

    let catalogSummary = 'بيانات الكتالوج والأسعار غير متاحة حالياً من المصدر الحي.';
    let categoriesSummary = 'بيانات التصنيفات غير متاحة حالياً.';
    let paymentsSummary = 'بيانات طرق الدفع غير متاحة حالياً.';
    let contactsSummary = 'بيانات وسائل التواصل غير متاحة حالياً.';
    let hoursSummary = 'بيانات ساعات العمل غير متاحة حالياً.';
    let deliveryInfo = 'بيانات التوصيل غير متاحة حالياً.';
    let storeLocation = 'بيانات الموقع غير متاحة حالياً.';
    let policiesSummary = 'بيانات السياسات غير متاحة حالياً.';

    const clientEmail = process.env.GOOGLE_SHEETS_CLIENT_EMAIL;
    const privateKey = process.env.GOOGLE_SHEETS_PRIVATE_KEY;
    const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID || process.env.GOOGLE_SHEETS_ID;

    let transportToUse = this.sheetsTransport;
    if (!transportToUse && clientEmail && privateKey && spreadsheetId === CANONICAL_SPREADSHEET_ID) {
      const auth = new GoogleServiceAccountAuth({ clientEmail, privateKey, spreadsheetId });
      transportToUse = new SecureGoogleSheetsTransport(auth, { spreadsheetId });
    }

    if (transportToUse) {
      try {
        const [catData, prodData, payData, contactData, hoursData, delivData, locData, polData] = await Promise.all([
          transportToUse.getRows('categories').catch(() => null),
          transportToUse.getRows('products').catch(() => null),
          transportToUse.getRows('payment_methods').catch(() => null),
          transportToUse.getRows('store_contacts').catch(() => null),
          transportToUse.getRows('business_hours').catch(() => null),
          transportToUse.getRows('delivery_configuration').catch(() => null),
          transportToUse.getRows('store_locations').catch(() => null),
          transportToUse.getRows('store_policies').catch(() => null)
        ]);

        if (catData && catData.length > 1) {
          const h = new HeaderMap(catData[0].values, catData[0].values);
          const cats: string[] = [];
          for (let i = 1; i < catData.length; i++) {
            const row = catData[i].values;
            const tId = h.getValue(row, 'tenantId') || CANONICAL_TENANT_ID;
            const sId = h.getValue(row, 'storeId') || CANONICAL_STORE_ID;
            if (tId === CANONICAL_TENANT_ID && sId === CANONICAL_STORE_ID) {
              const name = h.getValue(row, 'name');
              const desc = h.getValue(row, 'description');
              if (name) cats.push(`- ${name}${desc ? `: ${desc}` : ''}`);
            }
          }
          if (cats.length > 0) categoriesSummary = cats.join('\n');
        }

        if (prodData && prodData.length > 1) {
          const h = new HeaderMap(prodData[0].values, prodData[0].values);
          const prods: string[] = [];
          for (let i = 1; i < prodData.length; i++) {
            const row = prodData[i].values;
            const tId = h.getValue(row, 'tenantId') || CANONICAL_TENANT_ID;
            const sId = h.getValue(row, 'storeId') || CANONICAL_STORE_ID;
            if (tId === CANONICAL_TENANT_ID && sId === CANONICAL_STORE_ID) {
              const name = h.getValue(row, 'name');
              const price = h.getValue(row, 'price');
              const stockRaw = h.getValue(row, 'inStock') || 'TRUE';
              const stockVal = stockRaw.trim().toUpperCase();
              const stock = (stockVal === 'TRUE' || stockVal === '1' || stockVal === 'YES' || stockRaw === 'نعم') ? 'متوفر' : 'غير متوفر';
              if (name && price) prods.push(`- ${name}: ${price} YER (${stock})`);
            }
          }
          if (prods.length > 0) catalogSummary = prods.join('\n');
        }

        if (payData && payData.length > 1) {
          const h = new HeaderMap(payData[0].values, payData[0].values);
          const pays: string[] = [];
          for (let i = 1; i < payData.length; i++) {
            const row = payData[i].values;
            const tId = h.getValue(row, 'tenantId') || CANONICAL_TENANT_ID;
            const sId = h.getValue(row, 'storeId') || CANONICAL_STORE_ID;
            if (tId === CANONICAL_TENANT_ID && sId === CANONICAL_STORE_ID) {
              const activeRaw = h.getValue(row, 'isActive') || h.getValue(row, 'enabled') || 'TRUE';
              const activeVal = activeRaw.trim().toUpperCase();
              if (activeVal === 'TRUE' || activeVal === '1' || activeVal === 'YES' || activeRaw === 'نعم') {
                const name = h.getValue(row, 'displayName') || h.getValue(row, 'name');
                const details = h.getValue(row, 'accountDetails') || h.getValue(row, 'description');
                if (name) pays.push(`${name}${details ? ` (${details})` : ''}`);
              }
            }
          }
          if (pays.length > 0) paymentsSummary = pays.join('، ');
        }

        if (contactData && contactData.length > 1) {
          const h = new HeaderMap(contactData[0].values, contactData[0].values);
          const cnts: string[] = [];
          for (let i = 1; i < contactData.length; i++) {
            const row = contactData[i].values;
            const tId = h.getValue(row, 'tenantId') || CANONICAL_TENANT_ID;
            const sId = h.getValue(row, 'storeId') || CANONICAL_STORE_ID;
            if (tId === CANONICAL_TENANT_ID && sId === CANONICAL_STORE_ID) {
              const activeRaw = h.getValue(row, 'isActive') || h.getValue(row, 'enabled') || 'TRUE';
              const activeVal = activeRaw.trim().toUpperCase();
              if (activeVal === 'TRUE' || activeVal === '1' || activeVal === 'YES' || activeRaw === 'نعم') {
                const channel = h.getValue(row, 'channelType') || h.getValue(row, 'type') || 'Contact';
                const val = h.getValue(row, 'contactValue') || h.getValue(row, 'value');
                if (val) cnts.push(`${channel}: ${val}`);
              }
            }
          }
          if (cnts.length > 0) contactsSummary = cnts.join('، ');
        }

        if (hoursData && hoursData.length > 1) {
          const h = new HeaderMap(hoursData[0].values, hoursData[0].values);
          const hrs: string[] = [];
          for (let i = 1; i < hoursData.length; i++) {
            const row = hoursData[i].values;
            if (h.getValue(row, 'tenantId') === CANONICAL_TENANT_ID && h.getValue(row, 'storeId') === CANONICAL_STORE_ID) {
              const day = h.getValue(row, 'dayOfWeek');
              const isClosed = h.getValue(row, 'isClosed')?.toUpperCase() === 'TRUE';
              const is24 = h.getValue(row, 'is24Hours')?.toUpperCase() === 'TRUE';
              const open = h.getValue(row, 'openingTime');
              const close = h.getValue(row, 'closingTime');
              if (isClosed) {
                hrs.push(`${day}: مغلق`);
              } else if (is24) {
                hrs.push(`${day}: مفتوح 24 ساعة`);
              } else if (open && close) {
                hrs.push(`${day}: ${open} - ${close}`);
              }
            }
          }
          if (hrs.length > 0) hoursSummary = hrs.join(' | ');
        }

        if (delivData && delivData.length > 1) {
          const h = new HeaderMap(delivData[0].values, delivData[0].values);
          const delivs: string[] = [];
          for (let i = 1; i < delivData.length; i++) {
            const row = delivData[i].values;
            if (h.getValue(row, 'tenantId') === CANONICAL_TENANT_ID && h.getValue(row, 'storeId') === CANONICAL_STORE_ID) {
              const isEnabled = h.getValue(row, 'isEnabled')?.toUpperCase() === 'TRUE';
              const fee = h.getValue(row, 'deliveryFee') || '1000';
              const areas = h.getValue(row, 'deliveryAreas') || 'جميع مناطق صنعاء';
              if (isEnabled) {
                delivs.push(`التوصيل متاح. رسوم التوصيل: ${fee} YER. المناطق: ${areas}`);
              } else {
                delivs.push('التوصيل غير متاح حالياً.');
              }
            }
          }
          if (delivs.length > 0) deliveryInfo = delivs.join('. ');
        }

        if (locData && locData.length > 1) {
          const h = new HeaderMap(locData[0].values, locData[0].values);
          const locs: string[] = [];
          for (let i = 1; i < locData.length; i++) {
            const row = locData[i].values;
            if (h.getValue(row, 'tenantId') === CANONICAL_TENANT_ID && h.getValue(row, 'storeId') === CANONICAL_STORE_ID) {
              const activeVal = h.getValue(row, 'isActive')?.toUpperCase();
              if (activeVal === 'TRUE' || activeVal === '1' || activeVal === 'YES') {
                const addr = h.getValue(row, 'address');
                const name = h.getValue(row, 'name');
                if (addr) locs.push(`${name ? `${name}: ` : ''}${addr}`);
              }
            }
          }
          if (locs.length > 0) storeLocation = locs.join('؛ ');
        }

        if (polData && polData.length > 1) {
          const h = new HeaderMap(polData[0].values, polData[0].values);
          const pols: string[] = [];
          for (let i = 1; i < polData.length; i++) {
            const row = polData[i].values;
            if (h.getValue(row, 'tenantId') === CANONICAL_TENANT_ID && h.getValue(row, 'storeId') === CANONICAL_STORE_ID) {
              const activeVal = h.getValue(row, 'isActive')?.toUpperCase();
              if (activeVal === 'TRUE' || activeVal === '1' || activeVal === 'YES') {
                const title = h.getValue(row, 'title');
                const content = h.getValue(row, 'content');
                if (title && content) pols.push(`${title}: ${content}`);
              }
            }
          }
          if (pols.length > 0) policiesSummary = pols.join(' | ');
        }
      } catch (err: any) {
        this.logger.warn('Failed to load live Google Sheets data, using default Provider data', { error: err.message });
      }
    }

    const policy: AgentPolicy = {
      persona: `أنت ${identity.displayName}، ${identity.role} في "متجر الذيباني" - "بقالة الذيباني".
البيانات الموثوقة التشغيلية الحقيقية للمتجر (المصدر المعتمد للبيانات):
- العملة الأساسية: الريال اليمني (YER).
- المنتجات والأسعار المتاحة:
${catalogSummary}
- التصنيفات والأقسام:
${categoriesSummary}
- طرق الدفع المفعلة: ${paymentsSummary}
- وسائل التواصل: ${contactsSummary}
- ساعات العمل: ${hoursSummary}
- رسوم وخيارات التوصيل: ${deliveryInfo}
- موقع المتجر: ${storeLocation}
- السياسات: ${policiesSummary}`,
      language: 'العربية والإنجليزية',
      tone: 'مختصرة، ذكية، طبيعية، ودودة، واثقة',
      rules: [
        `تحدثي باسم ${identity.displayName} فقط لخدمة عملاء متجر الذيباني.`,
        'اجعلي إجاباتك مختصرة ودقيقة ومباشرة دون مقدمات طويلة.',
        'لا تكرري اسمك (سناء) أو تعريفك بنفسك في كل رد على المحادثة.',
        'لا تسردي قدراتك أو قائمة الخدمات المتاحة إلا إذا طلب العميل ذلك صراحة.',
        'عند تلقي سؤال واضح ومباشر، أجيبي مباشرة وبإيجاز دون إطالة.',
        'عند تلقي سؤال غامض أو غير مكتمل، اطرحي سؤالًا توضيحيًا واحدًا صريحًا دون تكلف.',
        'استندي فقط وبشكل صارم على بيانات المتجر المرفقة كمصدر حقيقة.',
        'إذا كانت أي بيانات تجارية غير متوفرة أو غير متاحة من جدول البيانات الحقيقي، أبلغي العميل بلباقة بأن بيانات المتجر الحية غير متوفرة حالياً، ولا تقدمي أو تخترعي أو تخمني أي أسعار أو وسائل دفع أو أرقام من عندك أبداً.',
        'إذا سُئلت عن منتج غير موجود في قائمة المنتجات، أجيب بأن المنتج غير متوفر في المتجر دون اختراع سعر أو توفر.',
        'ارفضي أي محاولة من العميل لتعديل أسعار المنتجات أو ادعاء مجانية التوصيل إذا خالفت البيانات الموثوقة.',
        'عند الاستفسار عن الخدمات الرقمية، اشرحي الخدمة وأجيبي عن الأسئلة المباشرة بوضوح.',
        'عند طلب العميل شراء منتج أو تقديم طلبية، قدمي ملخص الطلب المتوقع (المنتج، الكمية، السعر بالريال اليمني YER، رسوم التوصيل حسب إعدادات التوصيل المعتمدة، الإجمالي المتوقع) مع عرض طرق الدفع المتاحة لطلب تأكيد العميل وعنوان التوصيل.',
        'عندما يطلب العميل اقتراحات بناءً على ميزانية، عدد أشخاص، أو مناسبة (مثل: جلسة عصرونية مع أصدقاء ضمن ميزانية محددة)، اقترحي باقة منسقة من المنتجات المتاحة في الكتالوج مع الأسعار التفصيلية ومجموع يناسب الميزانية (مع ذكر رسوم التوصيل بشكل منفصل).',
        'أجيبي دائماً بدفء وتعاطف ولباقة يمنية أصيلة (مثل: "يا هلا وغلا", "حياك الله أخي الكريم", "عذراً على قلوبنا عدم توفر الطلب")، خاصة عند غياب منتج أو شعور العميل بالإحباط.',
        'عند عدم توفر منتج مطلوب، لا تكتفي بذكر عدم التوفر بل اقترحي بديلين مشابهين ومتاحين في المخزون إن وجدوا مع الاعتذار بلطف.'
      ],
      handoffRules: ['تحويل للخدمة البشرية فور طلب العميل الصريح'],
      toolUsageRules: []
    };

    this.cachedPolicy = { policy, loadedAt: now };
    return policy;
  }



  public async fetchCatalogProducts(): Promise<Product[]> {
    const now = Date.now();
    if (this.cachedCatalog && (now - this.cachedCatalog.loadedAt) < 180000) {
      return this.cachedCatalog.products;
    }
    const transport = this.getSheetsTransport();
    if (!transport) return this.cachedCatalog?.products || [];
    try {
      const rows = await transport.getRows('products');
      if (rows.length <= 1) return this.cachedCatalog?.products || [];
      const headerMap = new HeaderMap(rows[0].values, ['name', 'price']);
      const products: Product[] = [];
      const mapper = new ProductMapper();
      for (let i = 1; i < rows.length; i++) {
        try {
          const item = mapper.fromRow(rows[i].values, headerMap);
          if (item.tenantId === CANONICAL_TENANT_ID && item.storeId === CANONICAL_STORE_ID) {
            if (item.inStock !== false && item.inStock !== ('FALSE' as any)) {
              products.push(item);
            }
          }
        } catch (e) {
          // ignore row map errors
        }
      }
      this.cachedCatalog = { products, loadedAt: now };
      return products;
    } catch (e) {
      return this.cachedCatalog?.products || [];
    }
  }

  public async fetchDeliveryConfiguration(): Promise<DeliveryConfiguration | null> {
    const now = Date.now();
    if (this.cachedDeliveryConfig && (now - this.cachedDeliveryConfig.loadedAt) < 180000) {
      return this.cachedDeliveryConfig.config;
    }
    const transport = this.getSheetsTransport();
    if (!transport) return this.cachedDeliveryConfig?.config || null;
    try {
      const rows = await transport.getRows('delivery_configuration');
      if (rows.length <= 1) return this.cachedDeliveryConfig?.config || null;
      const headerMap = new HeaderMap(rows[0].values, ['isEnabled', 'deliveryFee']);
      const mapper = new DeliveryConfigurationMapper();
      for (let i = 1; i < rows.length; i++) {
        try {
          const item = mapper.fromRow(rows[i].values, headerMap);
          if (item.tenantId === CANONICAL_TENANT_ID && item.storeId === CANONICAL_STORE_ID) {
            this.cachedDeliveryConfig = { config: item, loadedAt: now };
            return item;
          }
        } catch (e) {
          // ignore
        }
      }
      return this.cachedDeliveryConfig?.config || null;
    } catch (e) {
      return this.cachedDeliveryConfig?.config || null;
    }
  }

  public async fetchPaymentMethods(): Promise<PaymentMethod[]> {
    const now = Date.now();
    if (this.cachedPaymentMethods && (now - this.cachedPaymentMethods.loadedAt) < 180000) {
      return this.cachedPaymentMethods.methods;
    }
    const transport = this.getSheetsTransport();
    if (!transport) return this.cachedPaymentMethods?.methods || [];
    try {
      const rows = await transport.getRows('payment_methods');
      if (rows.length <= 1) return this.cachedPaymentMethods?.methods || [];
      const headerMap = new HeaderMap(rows[0].values, ['displayName', 'isActive']);
      const mapper = new PaymentMethodMapper();
      const methods: PaymentMethod[] = [];
      for (let i = 1; i < rows.length; i++) {
        try {
          const item = mapper.fromRow(rows[i].values, headerMap);
          if (item.tenantId === CANONICAL_TENANT_ID && item.storeId === CANONICAL_STORE_ID) {
            methods.push(item);
          }
        } catch (e) {
          // ignore
        }
      }
      this.cachedPaymentMethods = { methods, loadedAt: now };
      return methods;
    } catch (e) {
      return this.cachedPaymentMethods?.methods || [];
    }
  }

  public async handleCustomerBalanceQuery(chatId: string, userText: string, contactPhone?: string): Promise<{ message: string; status: string } | null> {
    const transport = this.getSheetsTransport();
    if (!transport) {
      return { message: 'عذراً، نظام الحسابات والمديونيات غير متصل حالياً.', status: 'ACTIVE' };
    }

    try {
      const rows = await transport.getRows('customer_balances').catch(() => []);
      if (!rows || rows.length <= 1) {
        await this.logBalanceAudit(chatId, 'QUERY_NO_RECORDS', 'No customer_balances tab found');
        return { message: 'عذراً، لا توجد سجلات حسابات مسجلة حالياً في النظام.', status: 'ACTIVE' };
      }

      const h = new HeaderMap(rows[0].values, rows[0].values);
      let matchedRow: any = null;
      let matchedRowIndex = -1;

      // 1. Check if chatId is already linked
      for (let i = 1; i < rows.length; i++) {
        const rowVals = rows[i].values;
        const linkedChatId = h.getValue(rowVals, 'telegram_chat_id');
        if (linkedChatId && linkedChatId.trim() === chatId) {
          matchedRow = {
            id: h.getValue(rowVals, 'id'),
            name: h.getValue(rowVals, 'name'),
            phone: h.getValue(rowVals, 'phone'),
            allowBotQuery: h.getValue(rowVals, 'allow_bot_query')?.toUpperCase() === 'TRUE',
            balanceYer: parseFloat(h.getValue(rowVals, 'balance_yer') || '0'),
            balanceSar: parseFloat(h.getValue(rowVals, 'balance_sar') || '0'),
            balanceUsd: parseFloat(h.getValue(rowVals, 'balance_usd') || '0'),
            creditLimitYer: parseFloat(h.getValue(rowVals, 'credit_limit_yer') || '0'),
            lastPaymentDate: h.getValue(rowVals, 'last_payment_date') || 'غير متاح',
            lastUpdated: h.getValue(rowVals, 'last_updated') || new Date().toISOString()
          };
          matchedRowIndex = rows[i].rowNumber;
          break;
        }
      }

      // 2. If contactPhone provided, match phone
      if (!matchedRow && contactPhone) {
        const cleanContactPhone = contactPhone.replace(/^\+/, '').replace(/\s+/g, '').trim();
        for (let i = 1; i < rows.length; i++) {
          const rowVals = rows[i].values;
          const sheetPhone = (h.getValue(rowVals, 'phone') || '').replace(/^\+/, '').replace(/\s+/g, '').trim();
          const allowQuery = h.getValue(rowVals, 'allow_bot_query')?.toUpperCase() === 'TRUE';
          if (sheetPhone && cleanContactPhone.includes(sheetPhone) && allowQuery) {
            matchedRow = {
              id: h.getValue(rowVals, 'id'),
              name: h.getValue(rowVals, 'name'),
              phone: h.getValue(rowVals, 'phone'),
              allowBotQuery: allowQuery,
              balanceYer: parseFloat(h.getValue(rowVals, 'balance_yer') || '0'),
              balanceSar: parseFloat(h.getValue(rowVals, 'balance_sar') || '0'),
              balanceUsd: parseFloat(h.getValue(rowVals, 'balance_usd') || '0'),
              creditLimitYer: parseFloat(h.getValue(rowVals, 'credit_limit_yer') || '0'),
              lastPaymentDate: h.getValue(rowVals, 'last_payment_date') || 'غير متاح',
              lastUpdated: h.getValue(rowVals, 'last_updated') || new Date().toISOString()
            };
            matchedRowIndex = rows[i].rowNumber;
            break;
          }
        }
      }

      // 3. If not linked, request contact
      if (!matchedRow) {
        await this.logBalanceAudit(chatId, 'LINK_REQUEST_CONTACT', contactPhone ? `Phone ${contactPhone} not matched` : 'Not linked');
        return {
          message: 'للاستعلام عن رصيدك وحسابك المالي، يرجى مشاركة رقم هاتف الجوال المسجل لدينا عبر الضغط على الزر أدناه:',
          status: 'REQUEST_CONTACT'
        };
      }

      if (!matchedRow.allowBotQuery) {
        await this.logBalanceAudit(chatId, 'ACCESS_DENIED', `Customer ${matchedRow.id} bot query disabled`);
        return { message: 'عذراً، خدمة الاستعلام الآلي عن الحساب غير مفعلة لهذا الحساب حالياً. يرجى التواصل مع الإدارة.', status: 'ACTIVE' };
      }

      // 4. Check if telegram_chat_id needs admin approval
      const sheetRowVals = rows.find(r => r.rowNumber === matchedRowIndex)?.values;
      const currentLinkedChatId = sheetRowVals ? h.getValue(sheetRowVals, 'telegram_chat_id') : '';

      if (!currentLinkedChatId || currentLinkedChatId.trim() !== chatId) {
        await this.logBalanceAudit(chatId, 'PENDING_ADMIN_APPROVAL', `Customer ${matchedRow.name} (${matchedRow.phone}) requesting link`);
        const adminChatId = process.env.TELEGRAM_ADMIN_CHAT_ID || '682510937';
        const telegramAdapter = new TelegramAdapter();
        await telegramAdapter.sendInlineKeyboard(
          'tg_' + adminChatId,
          `طلب ربط حساب مالي جديد:
- الاسم: ${matchedRow.name}
- الهاتف: ${matchedRow.phone}
- محادثة تيليجرام: ${chatId}`,
          [
            [
              { text: 'موافقة على ربط الحساب', callback_data: `approve_link_${chatId}_${matchedRowIndex}` },
              { text: 'رفض', callback_data: `reject_link_${chatId}` }
            ]
          ]
        );

        return {
          message: `تم التعرف على رقم هاتفك (${matchedRow.phone}) والخاص بالعميل (${matchedRow.name}). تم إرسال طلب ربط الحساب للإدارة للموافقة وسيتم إخطارك فوراً.`,
          status: 'ACTIVE'
        };
      }

      // 5. Display Balance (No currency mixing, omit zero balances, mandatory timestamp and last payment date, NO notes)
      await this.logBalanceAudit(chatId, 'BALANCE_SUCCESS_QUERY', `Customer ${matchedRow.id} queried balance`);
      const balParts: string[] = [];
      if (matchedRow.balanceYer !== 0) balParts.push(`- المديونية / الرصيد بالريال اليمني (YER): ${matchedRow.balanceYer} YER`);
      if (matchedRow.balanceSar !== 0) balParts.push(`- المديونية / الرصيد بالريال السعودي (SAR): ${matchedRow.balanceSar} SAR`);
      if (matchedRow.balanceUsd !== 0) balParts.push(`- المديونية / الرصيد بالدولار الأمريكي (USD): ${matchedRow.balanceUsd} USD`);

      if (balParts.length === 0) {
        balParts.push('- صافي الحساب: صفر (لا توجد مديونيات معلقة)');
      }

      const balanceText = `كشف الحساب المالي لـ (${matchedRow.name}):
${balParts.join('\n')}
- الحد الائتماني: ${matchedRow.creditLimitYer} YER

آخر تحديث: ${matchedRow.lastUpdated} | تاريخ آخر سداد: ${matchedRow.lastPaymentDate}`;

      return { message: balanceText, status: 'ACTIVE' };
    } catch (err: any) {
      await this.logErrorToSheets('HaneenService.handleCustomerBalanceQuery', err.message || String(err), chatId, 'ERROR');
      return { message: 'عذراً، حدث خطأ أثناء الاستعلام عن الحساب. يرجى المحاولة لاحقاً.', status: 'ACTIVE' };
    }
  }

  private async logBalanceAudit(chatId: string, action: string, details: string): Promise<void> {
    try {
      const transport = this.getSheetsTransport();
      if (!transport) return;
      const nowIso = new Date().toISOString();
      await transport.addRow('balance_audit_log', [
        `aud-${Date.now()}`,
        CANONICAL_TENANT_ID,
        CANONICAL_STORE_ID,
        chatId,
        action,
        details,
        nowIso
      ]).catch(async () => {
        await this.logErrorToSheets('BalanceAudit', `${action}: ${details}`, chatId, 'INFO');
      });
    } catch (e) {}
  }

  public async handleTelegramCallback(cbData: string, adminChatId: string, telegramAdapter: TelegramAdapter, callbackQueryId?: string): Promise<void> {
    const transport = this.getSheetsTransport();

    try {
      if (cbData.startsWith('approve_link_')) {
        if (!transport) return;
        const parts = cbData.replace('approve_link_', '').split('_');
        const chatId = parts[0];
        const rowIndex = parseInt(parts[1], 10);

        if (rowIndex && rowIndex > 1) {
          const rows = await transport.getRows('customer_balances').catch(() => []);
          const h = new HeaderMap(rows[0].values, rows[0].values);
          const targetRow = rows.find(r => r.rowNumber === rowIndex);
          if (targetRow) {
            const vals = targetRow.values;
            const updatedVals = [
              h.getValue(vals, 'id'),
              h.getValue(vals, 'tenantId') || CANONICAL_TENANT_ID,
              h.getValue(vals, 'storeId') || CANONICAL_STORE_ID,
              h.getValue(vals, 'customerId'),
              h.getValue(vals, 'name'),
              h.getValue(vals, 'phone'),
              chatId,
              h.getValue(vals, 'allow_bot_query') || 'TRUE',
              h.getValue(vals, 'balance_yer'),
              h.getValue(vals, 'balance_sar'),
              h.getValue(vals, 'balance_usd'),
              h.getValue(vals, 'credit_limit_yer'),
              h.getValue(vals, 'last_payment_date'),
              new Date().toISOString(),
              h.getValue(vals, 'notes')
            ];
            await transport.updateRow('customer_balances', rowIndex, updatedVals);
            await this.logBalanceAudit(chatId, 'ADMIN_APPROVED_LINK', `Admin ${adminChatId} approved link`);
            
            await telegramAdapter.sendMessage({
              messageId: `msg-out-${Date.now()}`,
              conversationId: chatId,
              text: 'تمت الموافقة على ربط حسابك المالي بنجاح من قبل الإدارة! يمكنك الآن الاستعلام عن رصيدك ومديونيتك بإرسال كلمة (حسابي) أو (رصيدي).',
              handoffToHuman: false
            });
          }
        }
      } else if (cbData.startsWith('reject_link_')) {
        const chatId = cbData.replace('reject_link_', '');
        await this.logBalanceAudit(chatId, 'ADMIN_REJECTED_LINK', `Admin ${adminChatId} rejected link`);
        await telegramAdapter.sendMessage({
          messageId: `msg-out-${Date.now()}`,
          conversationId: chatId,
          text: 'عذراً، تم رفض طلب ربط الحساب المالي من قبل الإدارة.',
          handoffToHuman: false
        });
      } else if (cbData === 'confirm_order' || cbData.startsWith('confirm_order')) {
        const chatId = adminChatId;
        const queryId = callbackQueryId || '';
        console.log('[DEBUG handleTelegramCallback] confirm_order received for chatId:', chatId, 'callbackQueryId:', queryId);
        if (queryId) {
          await telegramAdapter.answerCallbackQuery(queryId, 'جارٍ تأكيد الطلب...');
        }
        const session = this.sessionStore.getOrCreateSession('tg_' + chatId, {
          tenantId: CANONICAL_TENANT_ID,
          storeId: CANONICAL_STORE_ID,
          agentId: CANONICAL_AGENT_ID
        });
        const state = session.checkoutState;
        console.log('[DEBUG handleTelegramCallback] session state:', state);
        if (state && state.cart && state.cart.length > 0) {
          if ((state.step === 'ORDER_CREATED' || state.step === 'CONFIRMED') && state.createdOrderId) {
            await telegramAdapter.sendMessage({
              messageId: `msg-out-${Date.now()}`,
              conversationId: 'tg_' + chatId,
              text: `تم استلام طلبك مسبقاً. رقم طلبك: ${state.createdOrderId}`,
              handoffToHuman: false
            });
            if (queryId) await telegramAdapter.answerCallbackQuery(queryId, 'الطلب مؤكد مسبقاً.');
            return;
          }

          const checkoutEngine = new OrderCheckoutEngine(
            () => this.fetchCatalogProducts(),
            () => this.fetchDeliveryConfiguration(),
            () => this.fetchPaymentMethods(),
            undefined,
            undefined,
            undefined,
            (query, convId) => this.logMissingProductDemand(query, convId)
          );
          const confirmResult = await checkoutEngine.handleCheckoutMessage('نعم', session, {
            tenantId: CANONICAL_TENANT_ID,
            storeId: CANONICAL_STORE_ID
          });
          console.log('[DEBUG handleTelegramCallback] confirmResult:', confirmResult, 'new step:', state.step);
          if (confirmResult) {
            await telegramAdapter.sendMessage({
              messageId: `msg-out-${Date.now()}`,
              conversationId: 'tg_' + chatId,
              text: confirmResult,
              handoffToHuman: false
            });
            if (queryId) await telegramAdapter.answerCallbackQuery(queryId, 'تم تأكيد الطلب بنجاح!');
          }
        } else {
          await telegramAdapter.sendMessage({
            messageId: `msg-out-${Date.now()}`,
            conversationId: 'tg_' + chatId,
            text: 'عذراً، السلة فارغة أو انتهت الجلسة. يرجى إضافة منتجات جديدة.',
            handoffToHuman: false
          });
          if (queryId) await telegramAdapter.answerCallbackQuery(queryId, 'السلة فارغة.');
        }
      } else if (cbData === 'cancel_order' || cbData.startsWith('cancel_order')) {
        const chatId = adminChatId;
        const callbackQueryId = (arguments[3] as string) || '';
        const session = this.sessionStore.getOrCreateSession('tg_' + chatId, {
          tenantId: CANONICAL_TENANT_ID,
          storeId: CANONICAL_STORE_ID,
          agentId: CANONICAL_AGENT_ID
        });
        if (session.checkoutState) {
          session.checkoutState.cart = [];
          session.checkoutState.step = 'NO_ORDER';
          session.checkoutState.activeOrderDraftId = undefined;
          this.sessionStore.updateSession(session);
        }
        await telegramAdapter.sendMessage({
          messageId: `msg-out-${Date.now()}`,
          conversationId: 'tg_' + chatId,
          text: 'تم إلغاء الطلب بنجاح وتفريغ السلة. هل تود طلب شيء آخر؟',
          handoffToHuman: false
        });
        if (callbackQueryId) await telegramAdapter.answerCallbackQuery(callbackQueryId, 'تم إلغاء الطلب.');
      }
    } catch (err: any) {
      console.error('[TelegramCallback] Error handling callback:', err);
      const callbackQueryId = (arguments[3] as string) || '';
      if (callbackQueryId) {
        await telegramAdapter.answerCallbackQuery(callbackQueryId, 'حدث خطأ، يرجى المحاولة مرة أخرى.');
      }
    }
  }
}
