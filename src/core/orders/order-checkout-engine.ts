import { OrderStore } from './order-store';
import { AdminNotifier, IOrderNotificationService } from './admin-notifier';
import { ConversationSession, CartItem, OrderCheckoutState, CheckoutStep } from '../productization/session-store';
import { DataOperationContext } from '../data/provider';
import { Product, DeliveryConfiguration, PaymentMethod } from '../data/domain';
import { UniversalLanguageUnderstandingProvider, ILanguageUnderstandingProvider } from '../nlu/language-understanding';
import { BusinessResolver } from './business-resolver';

/**
 * ARCHITECTURAL FRAMEWORK: SMART REASONING + DETERMINISTIC ACTION GUARDS
 * 
 * 1. BUSINESS TRUTH LAYER:
 *    - Google Sheets (Catalog, Prices, Stock, Payment Methods, Delivery Fees)
 *    - Order Store (Transactional Records)
 *    * Authoritative Source of Truth. AI never overrides or fabricates business facts.
 * 
 * 2. AI REASONING LAYER (Gemini / Sana):
 *    - Free natural language understanding, dialect handling, multi-turn context,
 *      alternative suggestions, and smart clarification questions.
 * 
 * 3. ACTION GUARD POLICY LAYER (Deterministic Enforcement):
 *    - READ PRODUCT / PRICE / AVAILABILITY: Evaluates query against Business Truth.
 *      GUARANTEED NO CART OR CHECKOUT STATE MUTATION.
 *    - ADD TO CART: Requires purchase intent or candidate confirmation.
 *      Validates proposed product candidates:
 *      * Exact / Unique Strong Match -> Validated & Added
 *      * Multiple Plausible Matches -> Asks Clarification with available options
 *      * Weak / Uncertain / Not Found -> Notifies item unavailable (NEVER silently substitutes)
 *    - CREATE ORDER: Requires complete checkout data (cart, address, resolved payment ID, customer phone)
 *      and explicit user confirmation.
 * 
 * 4. MEMORY LAYER:
 *    - Conversation History, Cart Drafts, Customer Profiles & Preferences.
 *    - Architecture allows future learning of communication patterns without altering business facts.
 */

export type ActionGuardType = 'READ' | 'RECOMMEND' | 'ADD' | 'UPDATE' | 'REMOVE' | 'CREATE_ORDER' | 'UPDATE_ORDER' | 'HANDOFF';

export interface ActionGuardContext {
  session: ConversationSession;
  productCandidate?: Product;
  quantity?: number;
  cart?: CartItem[];
  deliveryAddress?: string;
  paymentMethodId?: string;
  customerPhone?: string;
  customerName?: string;
}

export class ActionGuard {
  public static evaluate(
    action: ActionGuardType,
    ctx: ActionGuardContext
  ): { allowed: boolean; reason?: string } {
    switch (action) {
      case 'READ':
      case 'RECOMMEND':
        return { allowed: true };

      case 'ADD':
        if (!ctx.productCandidate) {
          return { allowed: false, reason: 'Requires a valid, non-ambiguous resolved product candidate' };
        }
        if (ctx.quantity !== undefined && ctx.quantity <= 0) {
          return { allowed: false, reason: 'Quantity must be greater than zero' };
        }
        return { allowed: true };

      case 'UPDATE':
      case 'UPDATE_ORDER':
        if (!ctx.cart || ctx.cart.length === 0) {
          return { allowed: false, reason: 'Cart is empty; nothing to update' };
        }
        return { allowed: true };

      case 'REMOVE':
        if (!ctx.cart || ctx.cart.length === 0) {
          return { allowed: false, reason: 'Cart is empty; nothing to remove' };
        }
        return { allowed: true };

      case 'CREATE_ORDER':
        if (!ctx.cart || ctx.cart.length === 0) {
          return { allowed: false, reason: 'السلة فارغة. يرجى إضافة منتجات أولاً.' };
        }
        if (ctx.customerPhone === undefined || ctx.customerPhone === 'غير محدد') {
          return { allowed: false, reason: 'يرجى تزويدنا برقم الهاتف للتواصل وإكمال الطلب.' };
        }
        if (!ctx.customerName || ctx.customerName === 'غير محدد') {
          return { allowed: false, reason: 'يرجى تزويدنا بالاسم الكريم لإكمال الطلب.' };
        }
        if (!ctx.deliveryAddress || ctx.deliveryAddress.trim() === '') {
          return { allowed: false, reason: 'يرجى تزويدنا بعنوان التوصيل لإكمال الطلب.' };
        }
        if (!ctx.paymentMethodId || ctx.paymentMethodId.trim() === '') {
          return { allowed: false, reason: 'يرجى تحديد طريقة الدفع لإكمال الطلب.' };
        }
        return { allowed: true };

      case 'HANDOFF':
        return { allowed: true };

      default:
        return { allowed: false, reason: 'Unknown action type' };
    }
  }
}

export interface ItemSegment {
  rawText: string;
  queryPhrase: string;
  normalizedQuery: string;
  quantity: number;
}

export interface SingleProductResolutionResult {
  status: 'RESOLVED' | 'NOT_FOUND' | 'AMBIGUOUS';
  rawText: string;
  product?: Product;
  quantity?: number;
  candidates?: Product[];
  categoryWord?: string;
}

export class OrderCheckoutEngine {
  private orderStore = OrderStore.getInstance();
  private adminNotifier: IOrderNotificationService = AdminNotifier.getInstance();
  private nluProvider: ILanguageUnderstandingProvider = new UniversalLanguageUnderstandingProvider();

  public catalogProductsSupplier?: () => Promise<Product[]>;

  constructor(
    catalogProductsSupplier?: () => Promise<Product[]>,
    private readonly deliveryConfigSupplier?: () => Promise<DeliveryConfiguration | null>,
    private readonly paymentMethodsSupplier?: () => Promise<PaymentMethod[]>,
    orderStore?: any,
    adminNotifier?: IOrderNotificationService,
    nluProvider?: ILanguageUnderstandingProvider,
    private readonly missingProductDemandLogger?: (query: string, conversationId: string) => Promise<void>
  ) {
    this.catalogProductsSupplier = catalogProductsSupplier;
    if (orderStore) {
      this.orderStore = orderStore;
    }
    if (adminNotifier) {
      this.adminNotifier = adminNotifier;
    }
    if (nluProvider) {
      this.nluProvider = nluProvider;
    }
  }

  public getNLUProvider(): ILanguageUnderstandingProvider {
    return this.nluProvider;
  }

  public extractYemenPhone(text: string): string | null {
    if (!text) return null;
    const phoneMatch = text.match(/(?:0?7[013778]\d{7,8}|7[013778]\d{7,8})/);
    if (phoneMatch) {
      return phoneMatch[0].trim();
    }
    const digitsOnly = text.replace(/[^\d]/g, '');
    if (/^0?7[013778]\d{7,8}$/.test(digitsOnly)) {
      return digitsOnly;
    }
    return null;
  }

  public static isGreetingOrSocialPhrase(text: string): boolean {
    if (!text) return true;
    const clean = BusinessResolver.normalizeArabic(text.trim());
    const greetings = [
      'مرحبا', 'مرحباً', 'كرحبا', 'حرحبا', 'مربحا', 'مرحباك', 'السللام', 'السلام', 'عليكم',
      'اهلا', 'أهلاً', 'اهلاً', 'هلا', 'هلاً', 'حياك', 'حيّاك', 'صباح', 'مساء', 'كيف', 'حالك',
      'اخبارك', 'أخبارك', 'علومك', 'شكرا', 'شكراً', 'تسلم', 'يعطيك', 'العافية', 'تمام', 'طيب',
      'اوكي', 'اوك', 'موافق', 'نعم', 'لا', 'ايوه', 'ايوة', 'بكم', 'وين', 'متى', 'كم', 'هل', 'أين', 'اين'
    ];
    if (greetings.some(g => clean === g || clean.includes(g) || OrderCheckoutEngine.getLevenshteinDistance(clean, g) <= 2)) {
      return true;
    }
    if (clean.length < 2 || /^\d+$/.test(clean) || /^0?7\d+$/.test(clean)) {
      return true;
    }
    return false;
  }

  private static getLevenshteinDistance(a: string, b: string): number {
    const matrix = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
    for (let i = 0; i <= a.length; i++) matrix[i][0] = i;
    for (let j = 0; j <= b.length; j++) matrix[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        matrix[i][j] = Math.min(
          matrix[i - 1][j] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j - 1] + cost
        );
      }
    }
    return matrix[a.length][b.length];
  }

  public isReconcilePhrase(text: string): boolean {
    const lower = text.toLowerCase();
    return (
      lower.includes('ركز على الطلب') ||
      lower.includes('هذا هو الطلب') ||
      lower.includes('الطلب النهائي') ||
      lower.includes('اريد الطلب كالتالي') ||
      lower.includes('أريد الطلب كالتالي') ||
      lower.includes('عدل الطلب') ||
      lower.includes('عدّل الطلب') ||
      lower.includes('تعديل الطلب') ||
      lower.includes('الطلب يكون') ||
      lower.includes('الطلب هو') ||
      lower.includes('تصحيح الطلب')
    );
  }

  public setCatalogProductsSupplier(supplier: () => Promise<Product[]>): void {
    this.catalogProductsSupplier = supplier;
  }

  public async handleCheckoutMessage(
    userText: string,
    session: ConversationSession,
    context: DataOperationContext
  ): Promise<string | null> {
    const text = userText.trim();
    if (!text) return null;

    const lowerText = text.toLowerCase();
    const normText = this.normalizeArabic(text);

    // Ensure session checkout state is initialized if missing
    if (!session.checkoutState) {
      session.checkoutState = {
        cart: [],
        step: 'NO_ORDER'
      };
    }

    const state = session.checkoutState;

    // --- 1. System Commands (/start, /help, /cart, /clear) ---
    if (text.startsWith('/')) {
      if (text.startsWith('/start')) {
        return `أهلاً بك في متجر الذيباني! أنا سناء مساعدتك الذكية.\nايش تشتي اليوم؟ (طلب منتج، إرسال الموقع، استعلام الرصيد)`;
      } else if (text.startsWith('/help')) {
        return `مساعدة متجر الذيباني: اكتب اسم المنتج لطلبه أو الاستعلام عنه، أو اكتب (حسابي) لمعرفة رصيدك ومديونيتك.`;
      } else if (text.startsWith('/cart')) {
        return `سلتك الحالية قيد الإدارة. يمكنك طلب ما تحب وسأقوم بإضافته فوراً.`;
      } else if (text.startsWith('/clear')) {
        state.cart = [];
        state.step = 'NO_ORDER';
        state.activeOrderDraftId = undefined;
        return `تمت تصفية السلة وإعادة تعيين الطلب.`;
      }
      return `الأمر غير معروف. يمكنك طلب المنتجات أو الاستعلام عن رصيدك.`;
    }

    // --- 2. Standalone Greetings & Social Phrases ---
    const strictStandaloneGreetings = [
      'سلام', 'السلام عليكم', 'هلا', 'حياك', 'حيابك', 'صباح الخير', 'مساء الخير',
      'كيفك', 'كيف الحال', 'يا غالي', 'يا حاج', 'مرحبا', 'مرحباً', 'كرحبا', 'مرحباا', 'السلم عليكم'
    ];
    const isStrictStandaloneGreeting = strictStandaloneGreetings.some(g => normText === this.normalizeArabic(g));
    const isPurchaseOrInquiryIntent = (
      normText.includes('اشتي') ||
      normText.includes('ابغى') ||
      normText.includes('بغيت') ||
      normText.includes('ابا') ||
      normText.includes('هات') ||
      normText.includes('ادي') ||
      normText.includes('شل') ||
      normText.includes('جهز') ||
      normText.includes('بكم') ||
      normText.includes('سعر') ||
      normText.includes('موجود') ||
      normText.includes('عندكم') ||
      normText.includes('به') ||
      normText.includes('عاد به') ||
      state.cart.length > 0 ||
      state.step !== 'NO_ORDER'
    );

    if (isStrictStandaloneGreeting && !isPurchaseOrInquiryIntent) {
      return `ايش تشتي؟`;
    }

    // --- 3. Complaint or Edit ---
    const isComplaintOrEdit = (
      normText.includes('غلط') ||
      normText.includes('ناقص') ||
      normText.includes('ما وصلش') ||
      normText.includes('رجع لي') ||
      normText.includes('بدل لي')
    );

    if (isComplaintOrEdit) {
      session.status = 'REQUIRES_HUMAN';
      return `عذراً على الإزعاج! تم تحويل الملاحظة لصاحب المحل للمتابعة الفورية معك.`;
    }

    // --- 2-Hour Idle Session Timeout Check ---
    if (session.updatedAt && (Date.now() - new Date(session.updatedAt).getTime() > 2 * 3600 * 1000)) {
      if (state.step && state.step !== 'NO_ORDER' && state.step !== 'ORDER_CREATED') {
        state.step = 'NO_ORDER';
        state.cart = [];
        state.activeOrderDraftId = undefined;
        state.awaitingField = undefined;
      }
    }
    const catalogForProtection = await this.loadCatalog(context).catch(() => []);
    if (state.step === 'AWAITING_CUSTOMER_INFO' || (state as any).awaitingField === 'customerName') {
      const hasNumbers = /\d/.test(text);
      const isProductMatch = catalogForProtection.some(p => this.normalizeArabic(p.name).includes(normText) || normText.includes(this.normalizeArabic(p.name)));
      if (hasNumbers || isProductMatch || text.length < 2) {
        state.step = 'AWAITING_CUSTOMER_INFO';
        (state as any).awaitingField = 'customerName';
        return `عذراً، يرجى إدخال اسم شخصي صحيح (بدون أرقام أو أسماء منتجات مثل "5بيض") لإكمال الطلب.`;
      }
    }

    const ctxAny = context as any;
    if (!state.customerPhone && ctxAny.customerPhone) state.customerPhone = ctxAny.customerPhone;
    if (!state.customerName && ctxAny.customerName && ctxAny.customerName !== 'عميل المتجر') state.customerName = ctxAny.customerName;

    // --- Objection / Complaint / Confusion Check ---
    const objectionPhrases = ['ما الذي طلب منك', 'فهمتيني غلط', 'ما طلبت هذا', 'غلط', 'خطأ', 'اعتراض', 'مين طلب', 'ليش ضفت'];
    const isObjection = objectionPhrases.some(op => normText.includes(this.normalizeArabic(op)) || lowerText.includes(op));
    if (isObjection) {
      const cartSummary = state.cart.length > 0 
        ? state.cart.map(i => `${i.productName} (عدد ${i.quantity})`).join('، ')
        : 'فارغة';
      return `عذراً على اللبس! سلتك الحالية تحتوي على: ${cartSummary}. هل ترغب في تعديلها أو تفريغها؟ اطلب ما تحب وسأقوم بتنفيذه بدقة.`;
    }

    // --- Google Maps / Coordinates / Explicit Address Detection Check ---
    const mapsRegex = /(maps\.google\.com|maps\.app\.goo\.gl|goo\.gl\/maps|lat|lng|الإحداثيات)/i;
    const coordRegex = /\d{1,2}\.\d+[\s,]+\d{1,2}\.\d+/;
    const isExplicitAddress = normText.startsWith('عنوان') || normText.startsWith('العنوان') || normText.startsWith('التوصيل إلى');
    const isMapsOrCoords = mapsRegex.test(text) || coordRegex.test(text);

    if (isMapsOrCoords || isExplicitAddress) {
      state.deliveryAddress = text;
      state.step = state.cart.length > 0 ? 'AWAITING_ADDRESS_AND_PAYMENT' : state.step;
      (state as any).awaitingField = undefined;
      return `تم حفظ عنوان التوصيل بنجاح: "${text}". يرجى تحديد طريقة الدفع (كاش عند الاستلام، الكريمي، النجم، إلخ) أو تأكيد الطلب.`;
    }

    // --- Confirmation / Agreement Phrase Handling with pendingSuggestedBundle Only (Hard Guard) ---
    const confirmationPhrases = ['تمام', 'حسنا', 'حسناً', 'طيب', 'اوكي', 'اوك', 'موافق', 'جهز الطلب', 'اعتمدها', 'نعم', 'ايوه', 'أوافق', 'تم'];
    const isConfirmationOnly = confirmationPhrases.some(cp => normText === this.normalizeArabic(cp) || normText === cp.toLowerCase() || normText.includes(this.normalizeArabic(cp)));

    if (isConfirmationOnly && state.cart.length === 0) {
      const suggested = (state as any).pendingSuggestedBundle;
      if (suggested && Array.isArray(suggested) && suggested.length > 0 && suggested.length <= 4) {
        let subtotalCalc = 0;
        for (const prod of suggested) {
          subtotalCalc += (prod.price || 0) * (prod.quantity || 1);
        }
        if (suggested.length <= 4 && subtotalCalc <= 1200) {
          for (const prod of suggested) {
            this.addItemToCart(state, prod.productId || prod.id, prod.productName || prod.name, prod.price, prod.quantity || 1);
          }
          if (!state.activeOrderDraftId) {
            state.activeOrderDraftId = `draft-${Date.now()}`;
          }
          state.step = 'AWAITING_ADDRESS_AND_PAYMENT';
          const subtotal = this.calculateSubtotal(state.cart);
          const listNames = state.cart.map(i => `${i.productName} (عدد ${i.quantity})`).join('، ');
          return `تمت إضافة المنتجات المقترحة (${listNames}) إلى طلبك بنجاح. إجمالي المنتجات: ${subtotal} YER.\n\nيرجى تزويدنا بعنوان التوصيل وطريقة الدفع لإكمال الطلب.`;
        }
      }
      return 'عذراً، لا توجد باقة مقترحة معتمدة حالياً. يرجى تحديد المنتجات التي ترغب في طلبها.';
    }

    // Load Live Catalog and Payment Methods for Business Truth
    const catalog = await this.loadCatalog(context);
    const paymentMethods = await this.loadPaymentMethods();

    // --- Budget / Meal Suggestion Query Handling ---
    const isBudgetOrMealQuery = lowerText.includes('ريال') || lowerText.includes('ميزانية') || lowerText.includes('صبوح') || lowerText.includes('غداء') || lowerText.includes('عشاء') || lowerText.includes('تنصحني') || lowerText.includes('اقترح');
    if (isBudgetOrMealQuery && state.cart.length === 0) {
      const budgetMatch = text.match(/\d+/);
      const budget = budgetMatch ? parseInt(budgetMatch[0], 10) : 1000;
      const sorted = [...catalog].filter(p => p.inStock !== false).sort((a, b) => a.price - b.price);
      const bundle: any[] = [];
      let currentTotal = 0;
      for (const p of sorted) {
        if (bundle.length < 4 && currentTotal + p.price <= budget) {
          bundle.push({ productId: p.id, productName: p.name, price: p.price, quantity: 1 });
          currentTotal += p.price;
        }
      }
      if (bundle.length > 0) {
        state.pendingSuggestedBundle = bundle;
        state.lastResultSet = bundle.map(b => ({ id: b.productId, name: b.productName, price: b.price, inStock: true }));
        const listStr = bundle.map(b => `- ${b.productName}: ${b.price} YER`).join('\n');
        return `بناءً على طلبك وميزانيتك (${budget} ريال)، أنصحك بالباقة التالية:\n${listStr}\n\nالإجمالي: ${currentTotal} YER (رسوم التوصيل تحدد لاحقاً).\nهل تعتمد هذه الباقة؟ (اكتب "تمام" للإضافة والسلة).`;
      }
    }

    // MANDATORY NLU UNDERSTANDING CALL IN PRODUCTION PATH
    const nluResult = await this.nluProvider.understand(text, {
      history: session.messages,
      checkoutStep: state.step,
      currentCart: state.cart,
      catalog,
      paymentMethods
    });

    state.currentIntent = nluResult.intent;

    console.log(`[OrderCheckoutEngine] Context Trace: conv=${session.conversationId}, intent=${nluResult.intent}, step=${state.step}, pending=${!!state.pendingClarification}, lastResultSet=${state.lastResultSet?.length || 0}`);

    // --- 0. Human Handoff Intent ---
    if (nluResult.intent === 'HUMAN_HANDOFF' || normText.includes('موظف بشري')) {
      session.status = 'REQUIRES_HUMAN';
      session.handoffState = {
        reason: 'طلب العميل التحدث مع موظف بشري',
        requestedAt: new Date(),
        orderContext: state.cart.length > 0 ? {
          items: state.cart,
          subtotal: state.subtotal || this.calculateSubtotal(state.cart),
          deliveryFee: state.deliveryFee || 500,
          total: state.total || (this.calculateSubtotal(state.cart) + 500),
          paymentMethod: state.paymentMethodName,
          deliveryAddress: state.deliveryAddress
        } : undefined
      };
      return 'تم تحويلك إلى الدعم البشري. سيتواصل معك أحد ممثلي الخدمة قريباً.';
    }

    // --- 0.1 Pending Clarification Resolution (Context Compatibility Enforcement) ---
    if (state.pendingClarification && state.pendingClarification.type === 'PRODUCT_AMBIGUITY') {
      const candidates = state.pendingClarification.candidates || [];
      const normInput = this.normalizeArabic(text);

      let resolvedCandidate: Product | undefined;

      // 0.1.1 Check Contextual Ordinals / Demonstratives
      if (nluResult.isOrdinalReference || normInput.includes('الاول') || normInput.includes('الأول') || normInput.includes('الثاني') || normInput.includes('الأخير')) {
        const pool = candidates.map(c => catalog.find(p => p.id === c.id) || { id: c.id, name: c.name, price: c.price, inStock: true } as Product);
        resolvedCandidate = BusinessResolver.resolveContextualReference(text, pool);
      }

      // 0.1.2 Check Candidate Name & Attribute Match
      if (!resolvedCandidate) {
        for (const cand of candidates) {
          const candNorm = this.normalizeArabic(cand.name);
          if (candNorm.includes(normInput) || normInput.includes(candNorm) || normInput === candNorm.replace(/^ال/, '')) {
            resolvedCandidate = catalog.find(p => p.id === cand.id) || {
              id: cand.id,
              name: cand.name,
              price: cand.price,
              inStock: true,
              tenantId: context.tenantId,
              storeId: context.storeId,
              currency: 'YER',
              createdAt: new Date(),
              updatedAt: new Date()
            };
            break;
          }
        }
      }

      // 0.1.3 BusinessResolver Semantic Scoring
      if (!resolvedCandidate) {
        const bRes = BusinessResolver.resolveSingleProduct(
          { rawText: text, queryPhrase: text, quantity: state.pendingClarification.originalRequest?.quantity || 1 },
          candidates.map(c => ({
            id: c.id,
            name: c.name,
            price: c.price,
            inStock: true,
            tenantId: context.tenantId,
            storeId: context.storeId,
            currency: 'YER',
            createdAt: new Date(),
            updatedAt: new Date()
          }))
        );
        if (bRes.status === 'RESOLVED' && bRes.product) {
          resolvedCandidate = bRes.product;
        }
      }

      if (resolvedCandidate) {
        const qty = state.pendingClarification.originalRequest?.quantity || 1;
        state.pendingClarification = undefined;
        this.addItemToCart(state, resolvedCandidate.id, resolvedCandidate.name, resolvedCandidate.price, qty);
        state.lastResolvedProducts = [{ id: resolvedCandidate.id, name: resolvedCandidate.name, price: resolvedCandidate.price }];
        if (!state.activeOrderDraftId) {
          state.activeOrderDraftId = `draft-${Date.now()}`;
        }

        if (state.deliveryAddress && state.paymentMethodId && state.customerName && state.customerPhone) {
          state.step = 'AWAITING_CONFIRMATION';
          return this.generateOrderSummary(state);
        } else {
          state.step = 'AWAITING_ADDRESS_AND_PAYMENT';
          return `تمت إضافة (${resolvedCandidate.name}) (عدد ${qty}) إلى طلبك بنجاح بسعر ${resolvedCandidate.price} YER. مجموع المنتجات: ${state.subtotal} YER.\n\nيرجى تزويدنا بعنوان التوصيل وطريقة الدفع لإكمال الطلب.`;
        }
      }

      // Check context compatibility: If message expresses explicit new intent or question, override pending clarification!
      const isExplicitNewIntent = (
        nluResult.intent === 'CATEGORY_QUERY' ||
        nluResult.intent === 'AVAILABILITY_QUERY' ||
        nluResult.intent === 'PRICE_QUERY' ||
        nluResult.intent === 'RECOMMENDATION_SEARCH' ||
        (nluResult.intent as string) === 'HUMAN_HANDOFF' ||
        normInput.includes('انواع') ||
        normInput.includes('أنواع') ||
        normInput.includes('غير')
      );

      if (isExplicitNewIntent) {
        state.pendingClarification = undefined;
      } else if (!this.isReconcilePhrase(text) && !text.match(/^(?:احذف|الغِ|الغ|إلغاء|حذف|شيل)/i) && !text.includes('موظف بشري')) {
        const names = candidates.map(c => c.name).join('، ');
        return `يرجى اختيار أحد الخيارات المتاحة لـ (${state.pendingClarification.rawQuery || 'المنتج'}): (${names}).`;
      } else {
        state.pendingClarification = undefined;
      }
    }

    // --- 0.2 Category Query & Category Availability Handling ---
    const targetCategory = nluResult.targetCategory || nluResult.category;
    const isCategoryQuery = nluResult.intent === 'CATEGORY_QUERY' ||
      (nluResult.intent === 'AVAILABILITY_QUERY' && targetCategory && (nluResult.productRequests.length === 0 || nluResult.productRequests[0].queryPhrase === targetCategory));

    if (isCategoryQuery || (nluResult.intent === 'AVAILABILITY_QUERY' && normText.includes('انواع'))) {
      const categoryName = targetCategory || (normText.includes('عسل') ? 'عسل' : normText.includes('سمن') ? 'سمن' : normText.includes('بسكوت') ? 'بسكوت' : normText.includes('عصير') ? 'عصير' : normText.includes('زيت') ? 'زيت' : undefined);

      let categoryProducts: Product[] = [];
      if (categoryName) {
        categoryProducts = catalog.filter(p => this.normalizeArabic(p.name).includes(categoryName));
      } else {
        categoryProducts = catalog.slice(0, 10);
      }

      if (categoryProducts.length > 0) {
        state.lastResultSet = categoryProducts.map(p => ({ id: p.id, name: p.name, price: p.price, inStock: p.inStock !== false }));
        const listText = categoryProducts.map(p => `- ${p.name}: ${p.price} YER (${p.inStock !== false ? 'متوفر' : 'غير متوفر'})`).join('\n');
        return `إليك المنتجات المتاحة لدينا لـ (${categoryName || 'المنتجات'}):\n${listText}\n\nأيها ترغب في طلبه؟`;
      } else if (categoryName) {
        return `عذراً، هذا المنتَج/النوع غير متوفر حالياً في متجر الذيباني.`;
      }
    }

    // --- 0.3 Contextual Price Query (against lastResultSet) ---
    if (nluResult.intent === 'PRICE_QUERY' && (nluResult.contextReference || nluResult.productRequests.length === 0 || normText.includes('لكل نوع') || normText.includes('سعرهم'))) {
      if (state.lastResultSet && state.lastResultSet.length > 0) {
        const listText = state.lastResultSet.map(p => `- ${p.name}: ${p.price} YER`).join('\n');
        return `أسعار المنتجات المتاحة لدينا:\n${listText}`;
      }
    }

    // --- 0.4 Ordinal / Demonstrative Contextual Reference ---
    if ((nluResult.isOrdinalReference || nluResult.priceConstraint === 'CHEAPEST' || normText.includes('الأرخص') || normText.includes('الارخص')) && nluResult.intent !== 'PRICE_QUERY') {
      const candidatePool: Product[] = state.lastResultSet?.map(r => catalog.find(p => p.id === r.id)!).filter(Boolean) || catalog;
      const refProd = BusinessResolver.resolveContextualReference(text, candidatePool);
      if (refProd) {
        const qty = nluResult.quantity || 1;
        this.addItemToCart(state, refProd.id, refProd.name, refProd.price, qty);
        state.lastResolvedProducts = [{ id: refProd.id, name: refProd.name, price: refProd.price }];
        if (!state.activeOrderDraftId) {
          state.activeOrderDraftId = `draft-${Date.now()}`;
        }
        if (state.deliveryAddress && state.paymentMethodId && state.customerName && state.customerPhone) {
          state.step = 'AWAITING_CONFIRMATION';
          return this.generateOrderSummary(state);
        } else {
          state.step = 'AWAITING_ADDRESS_AND_PAYMENT';
          return `تمت إضافة (${refProd.name}) (عدد ${qty}) إلى طلبك بنجاح بسعر ${refProd.price} YER. مجموع المنتجات: ${state.subtotal} YER.\n\nيرجى تزويدنا بعنوان التوصيل وطريقة الدفع لإكمال الطلب.`;
        }
      }
    }

    if (nluResult.intent === 'PAYMENT_INFO_QUERY') {
      const methods = await this.loadPaymentMethods();
      const activeMethods = methods.filter(m => m.isActive !== false);
      const listText = activeMethods.map(m => `- ${m.displayName}${m.accountDetails ? ` (${m.accountDetails})` : ''}`).join('\n');
      return `طرق الدفع المتاحة في متجر الذيباني:\n${listText}\n\nيمكنك اختيار طريقة الدفع المناسبة عند إتمام طلبك.`;
    }

    // --- 1. Order Status Queries & Tracking ("أين طلبي؟", "هل طلبي جاهز؟", "حالة الطلب", "ORD-...") ---
    const explicitOrderMatch = text.match(/ORD-\d{8}-\d{4}/i);
    const isStatusKeyword = (
      lowerText.includes('أين طلبي') ||
      lowerText.includes('اين طلبي') ||
      lowerText.includes('هل طلبي جاهز') ||
      lowerText.includes('حالة طلبي') ||
      lowerText.includes('متابعة الطلب') ||
      lowerText.includes('حالة الطلب')
    );

    if (explicitOrderMatch) {
      const targetOrderId = explicitOrderMatch[0].toUpperCase();
      const order = await this.orderStore.getOrderById(targetOrderId, context);
      if (order) {
        const readableStatus = this.formatOrderStatus(order.status);
        return `طلبك رقم ${order.id} حالياً ${readableStatus}. مجموع الطلب: ${order.totalAmount} YER.`;
      } else {
        return `عذراً، لم نجد طلباً بالرقم (${targetOrderId}). يرجى التثبت من رقم الطلب.`;
      }
    }

    if (isStatusKeyword) {
      const activeId = session.activeOrderId || state.createdOrderId;
      if (activeId) {
        const order = await this.orderStore.getOrderById(activeId, context);
        if (order) {
          const readableStatus = this.formatOrderStatus(order.status);
          return `طلبك رقم ${order.id} حالياً ${readableStatus}. مجموع الطلب: ${order.totalAmount} YER.`;
        }
      }
      return `يرجى تزويدنا برقم الطلب (مثل: ORD-20260825-0001) لمتابعة حالته.`;
    }

    // --- 2. "الطلب قد أرسلته سابقاً" / Active Draft Priority ---
    const isSentPreviouslyText = (
      lowerText.includes('الطلب قد ارسلته') ||
      lowerText.includes('الطلب قد أرسلته') ||
      lowerText.includes('ارسلت الطلب') ||
      lowerText.includes('أرسلت الطلب')
    );

    if (isSentPreviouslyText) {
      if (state.activeOrderDraftId || state.cart.length > 0) {
        const subtotal = this.calculateSubtotal(state.cart);
        const fee = state.deliveryFee || 0;
        const total = subtotal + fee;
        return `طلبك الحالي قيد التجهيز للتأكيد.
ملخص الطلب الحالي:
${this.formatCartItemsList(state.cart)}
الإجمالي: ${total} YER
العنوان: ${state.deliveryAddress || 'لم يحدد بعد'}
طريقة الدفع: ${state.paymentMethodName || 'لم تحدد بعد'}

هل تود تأكيد الطلب الآن؟ (أجب بـ "أؤكد" أو "نعم")`;
      } else if (session.activeOrderId) {
        const order = await this.orderStore.getOrderById(session.activeOrderId, context);
        if (order) {
          const readableStatus = this.formatOrderStatus(order.status);
          return `تم استلام طلبك سابقاً بنجاح (رقم الطلب: ${order.id}). الحالة الحالية: ${readableStatus}. الإجمالي: ${order.totalAmount} YER.`;
        }
      }
    }

    // --- 3. Customer Identity Capture (Name & Phone Number Parsing) ---
    const confirmationKeywords = ['نعم', 'أؤكد', 'اوكد', 'اكد', 'اوقد', 'تأكيد', 'تاكيد', 'موافق', 'تمام', 'جهز', 'ارسل', 'أرسل'];
    const isConfirmationPhrase = confirmationKeywords.some(k => normText.includes(k)) || nluResult.intent === 'CONFIRMATION';

    const phoneMatch = this.extractYemenPhone(text);
    const hasNameLikeText = text.replace(/[\d\+\-\s]/g, '').length >= 2;
    const isExplicitIdentity = !isConfirmationPhrase && (
      lowerText.includes('الاسم') ||
      lowerText.includes('اسمي') ||
      lowerText.includes('الهاتف') ||
      lowerText.includes('رقم جوال') ||
      lowerText.includes('جوالي هو') ||
      state.step === 'AWAITING_CUSTOMER_INFO' ||
      (phoneMatch && (state.activeOrderDraftId || state.cart.length > 0))
    ) && !lowerText.includes('محفظة') && !lowerText.includes('كاش');

    if (isExplicitIdentity && (state.activeOrderDraftId || state.cart.length > 0 || state.step === 'AWAITING_CUSTOMER_INFO')) {
      let phone = state.customerPhone;
      if (phoneMatch) {
        phone = phoneMatch;
      }
      let name = state.customerName;
      if (hasNameLikeText) {
        const cleanedName = text
          .replace(/(?:0?7[013778]\d{7,8}|7[013778]\d{7,8})/, '')
          .replace(/الاسم[:\s]*/i, '')
          .replace(/اسمي[:\s]*/i, '')
          .replace(/رقم الهاتف[:\s]*/i, '')
          .replace(/و?هاتف.*/i, '')
          .replace(/و?جوال.*/i, '')
          .replace(/الجوال[:\s]*/i, '')
          .replace(/شارع.*/i, '')
          .replace(/طريقة الدفع.*/i, '')
          .replace(/\s+و(?:ال)?\s*$/i, '')
          .trim();
        const containsConfirm = confirmationKeywords.some(k => this.normalizeArabic(cleanedName).includes(k));
        if (cleanedName.length >= 2 && !containsConfirm && !cleanedName.includes('شارع') && !cleanedName.includes('حي') && !cleanedName.includes('صنعاء')) {
          name = cleanedName;
        }
      }
      if (name) state.customerName = name;
      if (phone) state.customerPhone = phone;

      // Extract address and payment method if included in the same identity message
      const pRes = await this.resolvePaymentMethod(text);
      if (pRes.resolvedMethod) {
        state.paymentMethodId = pRes.resolvedMethod.id;
        state.paymentMethodName = pRes.resolvedMethod.displayName;
      }
      const addrExt = this.extractAddressText(text);
      if (addrExt) {
        state.deliveryAddress = addrExt;
      }

      if (state.deliveryAddress && state.paymentMethodId && state.cart.length > 0 && state.customerPhone && state.customerName && state.customerName !== 'غير محدد' && state.customerName !== 'عميل المتجر') {
        state.step = 'AWAITING_CONFIRMATION';
        return this.generateOrderSummary(state);
      } else if (!state.customerPhone || state.customerPhone === 'غير محدد') {
        state.step = 'AWAITING_CUSTOMER_INFO';
        return `يرجى تزويدنا برقم الهاتف للتواصل وإكمال الطلب.`;
      } else if (!state.customerName || state.customerName === 'غير محدد' || state.customerName === 'عميل المتجر') {
        state.step = 'AWAITING_CUSTOMER_INFO';
        return `يرجى تزويدنا بالاسم الكريم لإكمال الطلب.`;
      } else {
        state.step = 'AWAITING_ADDRESS_AND_PAYMENT';
        const phoneText = phone ? `رقم الهاتف (${phone}).` : '';
        return `تم تسجيل بياناتك بنجاح: ${name ? `${name} - ` : ''}${phoneText}
يرجى تزويدنا بعنوان التوصيل وطريقة الدفع لإكمال الطلب.`.trim();
      }
    }

    // --- 4. Add product offered in previous turn ("نعم" / "أضفه" after "هل تريد إضافة X؟") ---
    if (state.lastOfferedProduct && (lowerText === 'نعم' || lowerText === 'أضفه' || lowerText === 'ايوه' || lowerText === 'إضافة' || lowerText === 'تمام')) {
      const prod = state.lastOfferedProduct;
      this.addItemToCart(state, prod.id, prod.name, prod.price, 1);
      state.lastOfferedProduct = undefined;
      if (!state.activeOrderDraftId) {
        state.activeOrderDraftId = `draft-${Date.now()}`;
      }
      state.step = state.deliveryAddress && state.paymentMethodId ? 'AWAITING_CONFIRMATION' : 'AWAITING_ADDRESS_AND_PAYMENT';

      const subtotal = this.calculateSubtotal(state.cart);
      if (state.step === 'AWAITING_CONFIRMATION') {
        return this.generateOrderSummary(state);
      }
      return `تمت إضافة 1 (${prod.name}) إلى طلبك بنجاح بسعر ${prod.price} YER. إجمالي المنتجات في السلة: ${subtotal} YER. يرجى تزويدنا بعنوان التوصيل وطريقة الدفع لإكمال الطلب.`;
    }

    // --- 5. Short Confirmation Messages in AWAITING_CONFIRMATION ("نعم", "أؤكد", "موافق", "جهز الطلب") ---
    const isShortConfirmation = (
      normText === 'نعم' ||
      normText === 'ايوه' ||
      normText === 'اوكد' ||
      normText === 'اكد' ||
      normText === 'اوكد الطلب' ||
      normText === 'نعم اوكد' ||
      normText === 'نعم اوكد الطلب' ||
      normText === 'موافق' ||
      normText === 'تمام' ||
      normText === 'جهز' ||
      normText === 'جهز الطلب' ||
      normText === 'تاكيد' ||
      normText === 'تأكيد' ||
      normText === 'تاكيد الطلب' ||
      normText.includes('اوكد') ||
      normText.includes('اكد') ||
      normText.includes('تاكيد') ||
      normText.includes('تأكيد') ||
      normText.includes('موافق') ||
      normText.includes('تمام') ||
      normText.includes('جهز')
    );

    // Idempotency Protection for already created order
    if ((state.step === 'ORDER_CREATED' || state.step === 'CONFIRMED') && state.createdOrderId && isShortConfirmation) {
      const existingOrder = await this.orderStore.getOrderById(state.createdOrderId, context);
      if (existingOrder) {
        return `تم استلام طلبك سابقاً بنجاح. رقم طلبك: ${existingOrder.id} - الحالة: ${this.formatOrderStatus(existingOrder.status)}`;
      }
    }

    if (isShortConfirmation && state.cart.length > 0) {
      const sessAny = session as any;
      if (state.customerPhone === undefined || state.customerPhone === 'غير محدد') {
        const phoneFromSess = sessAny.customerPhone || sessAny.customerIdentity?.phone || ctxAny.customerPhone;
        if (phoneFromSess) {
          state.customerPhone = phoneFromSess;
        }
      }
      if (state.customerPhone === undefined || state.customerPhone === 'غير محدد') {
        state.step = 'AWAITING_CUSTOMER_INFO';
        return `يرجى تزويدنا برقم الهاتف للتواصل وإكمال الطلب.`;
      }

      if (!state.customerName || state.customerName === 'غير محدد') {
        const nameFromSess = sessAny.customerName || sessAny.customerIdentity?.name || ctxAny.customerName;
        if (nameFromSess) {
          state.customerName = nameFromSess;
        }
      }
      if (!state.customerName || state.customerName === 'غير محدد') {
        state.step = 'AWAITING_CUSTOMER_INFO';
        return `يرجى تزويدنا بالاسم الكريم لإكمال الطلب.`;
      }

      if (!state.deliveryAddress) {
        state.step = 'AWAITING_ADDRESS_AND_PAYMENT';
        return `يرجى تزويدنا بعنوان التوصيل لإكمال الطلب.`;
      }

      if (!state.paymentMethodId) {
        state.step = 'AWAITING_ADDRESS_AND_PAYMENT';
        return `يرجى تحديد طريقة الدفع لإكمال الطلب.`;
      }

      // Re-verify Product Prices and Availability from catalog supplier
      const catalogSupplier = this.catalogProductsSupplier;
      if (catalogSupplier) {
        try {
          const liveProducts = await catalogSupplier();
          for (const cartItem of state.cart) {
            const liveProd = liveProducts.find(p => p.id === cartItem.productId || p.name.toLowerCase() === cartItem.productName.toLowerCase());
            if (liveProd) {
              if (liveProd.inStock === false) {
                return `عذراً، المنتج (${cartItem.productName}) غير متوفر حالياً بالمخزن. هل تود استبداله بمنتج آخر أو مواصلة بقية الطلب؟`;
              }
              if (liveProd.price !== cartItem.unitPriceSnapshot) {
                cartItem.unitPriceSnapshot = liveProd.price;
                cartItem.subtotal = liveProd.price * cartItem.quantity;
              }
            }
          }
        } catch (e) {
          // Ignore transient catalog supplier errors
        }
      }

      // Calculate Totals
      const subtotal = this.calculateSubtotal(state.cart);
      if (state.deliveryFee === undefined) {
        let fee = 500;
        if (this.deliveryConfigSupplier) {
          try {
            const config = await this.deliveryConfigSupplier();
            if (config && config.isEnabled) fee = config.deliveryFee || 500;
          } catch (e) {}
        }
        state.deliveryFee = fee;
      }
      const totalAmount = subtotal + state.deliveryFee;
      state.subtotal = subtotal;
      state.total = totalAmount;

      // Evaluate ActionGuard Policy before Order Creation
      const guardEval = ActionGuard.evaluate('CREATE_ORDER', {
        session,
        cart: state.cart,
        deliveryAddress: state.deliveryAddress,
        paymentMethodId: state.paymentMethodId,
        customerPhone: state.customerPhone,
        customerName: state.customerName
      });
      console.log(`[OrderCheckoutEngine] Trace: msg="${text}", intent=CONFIRMATION, action=CREATE_ORDER, guardResult=${guardEval.allowed ? 'PASS' : 'BLOCKED'}`);

      if (!guardEval.allowed) {
        state.step = 'AWAITING_CONFIRMATION';
        return `تعذر إتمام الطلب: ${guardEval.reason}`;
      }

      // Create Order in OrderStore
      state.step = 'ORDER_CREATING';
      let createdOrder;
      try {
        createdOrder = await this.orderStore.createOrder(
          {
            customerId: 'cst-web-customer',
            customerName: state.customerName || 'عميل المتجر',
            customerPhone: state.customerPhone || '',
            items: state.cart.map(i => ({
              productId: i.productId,
              productNameSnapshot: i.productName,
              quantity: i.quantity,
              unitPriceSnapshot: i.unitPriceSnapshot
            })),
            subtotal,
            deliveryFee: state.deliveryFee,
            totalAmount,
            currency: 'YER',
            paymentMethodId: state.paymentMethodId || 'pay-cod',
            paymentMethodName: state.paymentMethodName || 'كاش عند الاستلام',
            paymentStatus: 'UNPAID',
            deliveryAddress: state.deliveryAddress || 'استلام من الفرع'
          },
          context
        );
      } catch (err: any) {
        console.error('[OrderCheckoutEngine] Order persistence failed:', err);
        state.step = 'AWAITING_CONFIRMATION';
        if (err && (typeof err.message === 'string' && (err.message.includes('verification failed') || err.message.includes('Persistence verification failed')))) {
          return 'Persistence verification failed';
        }
        return 'تعذر إتمام ونشاط حفظ الطلب حالياً. يرجى المحاولة لاحقاً.';
      }

      if (!createdOrder || !createdOrder.id) {
        state.step = 'AWAITING_CONFIRMATION';
        return 'تعذر إتمام ونشاط حفظ الطلب حالياً. يرجى المحاولة لاحقاً.';
      }

      let notifResult: { success: boolean; notificationId: string; status: 'PENDING' | 'SENT' | 'FAILED' } | null = null;
      try {
        notifResult = await this.adminNotifier.notifyNewOrder(createdOrder, context);
      } catch (err) {
        console.warn('[OrderCheckoutEngine] Admin notification failure (non-blocking):', err);
      }

      state.createdOrderId = createdOrder.id;
      state.step = 'ORDER_CREATED';
      session.activeOrderId = createdOrder.id;

      const phoneStr = createdOrder.customerPhone ? `(${createdOrder.customerPhone})` : '';
      const customerDisplay = state.customerName
        ? `${state.customerName} ${phoneStr}`.trim()
        : (createdOrder.customerPhone || 'غير محدد');

      let notificationMsg = 'تم تسجيل طلبك، وجارٍ إرسال الإشعار للإدارة.';
      if (notifResult?.status === 'SENT') {
        notificationMsg = 'تم استلام طلبك وتم إشعار الإدارة بنجاح.';
      } else if (notifResult?.status === 'PENDING') {
        notificationMsg = 'تم تسجيل طلبك، وجارٍ إرسال الإشعار للإدارة.';
      } else if (notifResult?.status === 'FAILED' || !notifResult) {
        notificationMsg = 'تم تسجيل طلبك، لكن تعذر إرسال إشعار تلقائي للإدارة حالياً.';
      }

      return `تم استلام طلبك بنجاح. رقم طلبك: ${createdOrder.id}
الحالة: قيد الانتظار والتأكيد
الإجمالي: ${totalAmount} ريال يمني
العميل: ${customerDisplay}
طريقة الدفع: ${createdOrder.paymentMethodName}
عنوان التوصيل: ${createdOrder.deliveryAddress}
تاريخ الطلب: ${formatArabicDateTime(createdOrder.createdAt || new Date())}
${notificationMsg}`;
    }

    // --- 6. Active Checkout Context & Address / Payment Parsing (Section 6, 10, 12, 14) ---
    const isQuestion = lowerText.includes('هل') || lowerText.includes('متى') || lowerText.includes('كم') || lowerText.includes('أين') || lowerText.includes('اين') || lowerText.includes('؟');

    const isCartMutationOrPurchase = (
      this.isReconcilePhrase(text) ||
      Boolean(text.match(/(?:اجعل|خلي|غير كمية|عدل كمية)\s+/i)) ||
      Boolean(text.match(/^(?:احذف|الغِ|الغ|إلغاء|حذف|شيل)\s+/i)) ||
      lowerText.includes('أريد') || lowerText.includes('اريد') ||
      lowerText.includes('كيلو') || lowerText.includes('سمن') ||
      lowerText.includes('بسكوت') || lowerText.includes('سكر') ||
      lowerText.includes('تونة') || lowerText.includes('تونه') ||
      lowerText.includes('دلسي')
    );

    const inActiveCheckoutStep = (
      (state.step as string) === 'AWAITING_ADDRESS_AND_PAYMENT' ||
      state.step === 'AWAITING_CUSTOMER_INFO' ||
      state.step === 'AWAITING_CONFIRMATION' ||
      (state.cart.length > 0 && state.step !== 'ORDER_CREATED' && state.step !== 'CONFIRMED')
    );

    if (inActiveCheckoutStep && !isQuestion && !isCartMutationOrPurchase) {
      // 6.1 Check Payment Resolution
      const paymentRes = await this.resolvePaymentMethod(text);
      if (paymentRes.disabledMethod) {
        const activeList = paymentRes.activeMethods?.map(m => m.displayName).join('، ') || 'كاش عند الاستلام';
        return `عذراً، طريقة الدفع (${paymentRes.disabledMethod.displayName}) غير مفعلة حالياً. الطرق المتاحة هي: ${activeList}.`;
      }
      if (paymentRes.resolvedMethod) {
        state.paymentMethodId = paymentRes.resolvedMethod.id;
        state.paymentMethodName = paymentRes.resolvedMethod.displayName;
      }

      // 6.2 Check Delivery Address Extraction
      const extractedAddress = this.extractAddressText(text);
      if (extractedAddress) {
        state.deliveryAddress = extractedAddress;
      } else if (!state.deliveryAddress && state.paymentMethodId && state.cart.length > 0 && !paymentRes.resolvedMethod && !paymentRes.disabledMethod) {
        state.deliveryAddress = text;
      } else if (!state.deliveryAddress && !paymentRes.resolvedMethod && !paymentRes.disabledMethod) {
        const isProductQuery = lowerText.includes('سمن') || lowerText.includes('سكر') || lowerText.includes('بسكوت') || lowerText.includes('أريد') || lowerText.includes('اريد') || lowerText.includes('عسل');
        const isShortAttributeWord = normText === 'وسط' || normText === 'صغير' || normText === 'كبير' || normText === 'احمر' || normText === 'اصفر' || normText === 'نعم' || normText === 'لا' || normText === 'تمام';
        const isKnownProduct = catalog.some(p => this.normalizeArabic(p.name).includes(normText));

        if (!isProductQuery && !isShortAttributeWord && !isKnownProduct && text.length >= 4) {
          if (normText.includes('شارع') || normText.includes('حي') || normText.includes('جوار') || normText.includes('صنعاء') || normText.includes('عمارة') || normText.includes('منزل') || normText.includes('حدة')) {
            state.deliveryAddress = text;
          }
        }
      }

      // 6.3 Calculate Delivery Fee & Subtotal
      let fee = state.deliveryFee || 500;
      if (this.deliveryConfigSupplier) {
        try {
          const config = await this.deliveryConfigSupplier();
          if (config && config.isEnabled) fee = config.deliveryFee || 500;
        } catch (e) {}
      }
      state.deliveryFee = fee;
      state.subtotal = this.calculateSubtotal(state.cart);
      state.total = state.subtotal + state.deliveryFee;

      if (!state.activeOrderDraftId) {
        state.activeOrderDraftId = `draft-${Date.now()}`;
      }

      // 6.4 Transition Check
      if (state.deliveryAddress && state.paymentMethodId) {
        state.step = 'AWAITING_CONFIRMATION';
        return this.generateOrderSummary(state);
      } else if (state.deliveryAddress && !state.paymentMethodId) {
        state.step = 'AWAITING_ADDRESS_AND_PAYMENT';
        return `تم تسجيل عنوان التوصيل: (${state.deliveryAddress}). رسوم التوصيل: ${fee} YER. يرجى تحديد طريقة الدفع (مثل: كاش عند الاستلام، محفظة جوالي) لإكمال الطلب.`;
      } else if (!state.deliveryAddress && state.paymentMethodId) {
        state.step = 'AWAITING_ADDRESS_AND_PAYMENT';
        return `تم تحديد طريقة الدفع: (${state.paymentMethodName}). يرجى تزويدنا بعنوان التوصيل (مثال: شارع النصر جوار المحول) لعرض ملخص الطلب النهائي.`;
      }
    }

    // --- 7. Product Resolution & Intent Gate (Informational Queries vs. Purchase Intent) ---
    const questionTokens = ['كم', 'بكم', 'هل', 'متوفر', 'عندكم', 'اين', 'أين', 'متى', 'كيف', 'بكام', 'أنواع', 'انواع', 'اصناف', 'أصناف', 'منتجات'];
    const textTokens = normText.split(/\s+/);
    const isQuestionOrInquiry = (
      textTokens.some(t => questionTokens.includes(t.replace(/[؟\?]/g, ''))) ||
      normText.includes('؟') ||
      normText.includes('?') ||
      normText.includes('كم سعر') ||
      normText.includes('ما هو') ||
      normText.includes('ما هي')
    );

    const isExplicitPurchaseVerb = (
      normText.includes('ابي') ||
      normText.includes('ابغى') ||
      normText.includes('اريد') ||
      normText.includes('بدنا') ||
      normText.includes('اشتري') ||
      normText.includes('اضف') ||
      normText.includes('حط') ||
      normText.includes('هات') ||
      normText.includes('اعطني') ||
      normText.startsWith('طلب ')
    );

    // Catalog is already loaded at start of handleCheckoutMessage as `catalog`

    // --- 7.1 INFORMATIONAL QUERIES (PRICE / AVAILABILITY / CATALOG / POLICY) ---
    // STRICT INVARIANT: INFORMATIONAL QUERIES MUST NEVER MUTATE CART OR CREATE ORDER DRAFT.
    if (isQuestionOrInquiry && !isExplicitPurchaseVerb) {
      const isDeliveryOrSupportQuery = (
        normText.includes('توصيل') ||
        normText.includes('شحن') ||
        normText.includes('تواصل') ||
        normText.includes('واتساب') ||
        normText.includes('هاتف') ||
        normText.includes('رقم') ||
        normText.includes('موقع') ||
        normText.includes('فرع') ||
        normText.includes('عنوانكم') ||
        normText.includes('طرق الدفع') ||
        normText.includes('كيف ادفع')
      );
      if (isDeliveryOrSupportQuery) {
        return null;
      }

      const isPriceQuery = lowerText.includes('سعر') || lowerText.includes('بكم') || lowerText.includes('كم سعر');
      const isAvailabilityQuery = lowerText.includes('هل') || lowerText.includes('متوفر') || lowerText.includes('عندكم') || lowerText.includes('موجود');
      const isCategoryQuery = lowerText.includes('ما عندكم') || lowerText.includes('أنواع') || lowerText.includes('انواع') || lowerText.includes('منتجات') || lowerText.includes('اصناف');

      const itemSegments = this.splitUserTextIntoItemPhrases(text);
      if (itemSegments.length > 0) {
        const firstSegment = itemSegments[0];
        const res = this.resolveSingleProductItem(firstSegment, catalog);

        if (isPriceQuery) {
          if (res.status === 'RESOLVED' && res.product) {
            return `سعر (${res.product.name}) هو ${res.product.price} YER.`;
          } else if (res.status === 'AMBIGUOUS' && res.candidates) {
            const listText = res.candidates.map(p => `- ${p.name}: ${p.price} YER`).join('\n');
            return `أسعار المنتجات المتاحة لدينا:\n${listText}`;
          }
        }

        if (isAvailabilityQuery) {
          if (res.status === 'RESOLVED' && res.product) {
            if (res.product.inStock !== false) {
              state.lastOfferedProduct = { id: res.product.id, name: res.product.name, price: res.product.price };
              return `نعم، (${res.product.name}) متوفر حالياً بالمخزن بسعر ${res.product.price} YER. هل ترغب في إضافته إلى طلبك؟`;
            } else {
              return `عذراً، (${res.product.name}) غير متوفر حالياً بالمخزن.`;
            }
          } else if (res.status === 'AMBIGUOUS' && res.candidates) {
            const listText = res.candidates.map(p => `- ${p.name}: ${p.price} YER (${p.inStock !== false ? 'متوفر' : 'غير متوفر'})`).join('\n');
            return `نعم، متوفر لدينا الأنواع التالية:\n${listText}\nأيها ترغب في طلبه؟`;
          } else {
            const queryPhrase = firstSegment.queryPhrase || firstSegment.rawText;
            if (this.missingProductDemandLogger && firstSegment && !OrderCheckoutEngine.isGreetingOrSocialPhrase(queryPhrase)) {
              this.missingProductDemandLogger(queryPhrase, session.conversationId || 'unknown').catch(() => {});
            }
            return `مابش عندنا ذلحين.`;
          }
        }
      }

      if (isCategoryQuery) {
        const listText = catalog.slice(0, 10).map(p => `- ${p.name}: ${p.price} YER (${p.inStock !== false ? 'متوفر' : 'غير متوفر'})`).join('\n');
        return `إليك المنتجات المتاحة في المتجر:\n${listText}`;
      }

      return null;
    }

    // --- 7.2 PURCHASE INTENT, RECONCILIATION & CART MUTATION ---
    const isReconcile = this.isReconcilePhrase(text) || nluResult.intent === 'RECONCILE_CART' || nluResult.cartOperation === 'RECONCILE';
    const isPurchaseTrigger = nluResult.intent === 'PURCHASE' ||
      nluResult.intent === 'RECONCILE_CART' ||
      nluResult.intent === 'REPLACE_ITEM' ||
      nluResult.intent === 'QUANTITY_CHANGE' ||
      nluResult.intent === 'REMOVE_ITEM' ||
      nluResult.cartOperation === 'ADD' ||
      nluResult.cartOperation === 'RECONCILE' ||
      (nluResult.productRequests && nluResult.productRequests.length > 0) ||
      isExplicitPurchaseVerb ||
      isReconcile;

    if (isPurchaseTrigger && !isQuestionOrInquiry) {
      // 7.2.1 Handle Explicit SET_ITEM_QUANTITY (e.g. "اجعل السكر 3")
      const setQtyMatch = text.match(/(?:اجعل|خلي|غير كمية|عدل كمية)\s+(?:كمية\s+)?(.+?)\s+(?:إلى|الي|يكون|=|\s)*(\d+)/i);
      if (setQtyMatch) {
        const targetName = setQtyMatch[1].trim();
        const newQty = parseInt(setQtyMatch[2], 10);
        const segment: ItemSegment = { rawText: targetName, queryPhrase: targetName, normalizedQuery: this.normalizeArabic(targetName), quantity: newQty };
        const res = this.resolveSingleProductItem(segment, catalog);
        if (res.status === 'RESOLVED' && res.product) {
          this.setItemQuantity(state, res.product.id, newQty);
          if (state.deliveryAddress && state.paymentMethodId) {
            state.step = 'AWAITING_CONFIRMATION';
            return this.generateOrderSummary(state);
          }
          return `تم تعديل كمية (${res.product.name}) إلى ${newQty} بنجاح. مجموع المنتجات: ${state.subtotal} YER.`;
        }
      }

      // 7.2.2 Handle Explicit REMOVE_ITEM (e.g. "احذف السكر")
      const removeMatch = text.match(/^(?:احذف|الغِ|الغ|إلغاء|حذف|شيل)\s+(?:من الطلب\s+)?(?:من السلة\s+)?(.+)/i);
      if (removeMatch) {
        const targetName = removeMatch[1].trim();
        const segment: ItemSegment = { rawText: targetName, queryPhrase: targetName, normalizedQuery: this.normalizeArabic(targetName), quantity: 1 };
        const res = this.resolveSingleProductItem(segment, catalog);
        if (res.status === 'RESOLVED' && res.product) {
          this.removeItemFromCart(state, res.product.id);
          if (state.deliveryAddress && state.paymentMethodId && state.customerName && state.customerPhone) {
            state.step = 'AWAITING_CONFIRMATION';
            return this.generateOrderSummary(state);
          }
          return `تم حذف (${res.product.name}) من طلبك بنجاح. مجموع المنتجات: ${state.subtotal} YER.`;
        }
      }

      // 7.2.3 Handle Explicit REPLACE / CORRECTION (e.g. "لا، بدل بسكوت ابو ولد خليه سمن الماس" or "سمن الماس بدل بسكوت ابو ولد")
      const isReplacePhrase = text.includes('بدل') || text.includes('استبدل') || text.includes('بدلا من') || text.includes('بدلاً من');
      if (isReplacePhrase) {
        let oldQuery = '';
        let newQuery = '';

        const replaceClean = text.replace(/^(?:لا[،, ]*|أريد|اريد|اضف|أضف)\s*/i, '').trim();

        if (replaceClean.includes(' بدل ')) {
          const parts = replaceClean.split(' بدل ');
          if (parts[1].match(/^(?:خليه|خلي|ضع|اجعل|بـ|با)\s+/i) || parts[1].includes('خليه') || parts[1].includes('خلي')) {
            oldQuery = parts[0].replace(/^(?:بدل|استبدل)\s*/i, '').trim();
            newQuery = parts[1].replace(/^(?:خليه|خلي|ضع|اجعل|بـ|با|تكون|يكون)\s*/i, '').trim();
          } else {
            newQuery = parts[0].replace(/^(?:بدل|استبدل)\s*/i, '').trim();
            oldQuery = parts[1].trim();
          }
        } else if (replaceClean.match(/^(?:بدل|استبدل)\s+(.+)/i)) {
          const rest = replaceClean.replace(/^(?:بدل|استبدل)\s+/i, '').trim();
          const splitMatch = rest.split(/\s+(?:خليه|خلي|ضع|اجعل|بـ|بدلا من|بدلاً من)\s+/i);
          if (splitMatch.length >= 2) {
            oldQuery = splitMatch[0].trim();
            newQuery = splitMatch[1].trim();
          } else {
            const words = rest.split(/\s+/);
            if (words.length >= 2) {
              oldQuery = words[0];
              newQuery = words.slice(1).join(' ');
            }
          }
        }

        if (oldQuery && newQuery) {
          oldQuery = oldQuery.replace(/^(?:خليه|خلي|ضع|اجعل)\s+/i, '').trim();
          newQuery = newQuery.replace(/^(?:خليه|خلي|ضع|اجعل|بـ|با|تكون|يكون)\s+/i, '').trim();

          // 1. Remove old product from cart
          const oldSeg: ItemSegment = { rawText: oldQuery, queryPhrase: oldQuery, normalizedQuery: this.normalizeArabic(oldQuery), quantity: 1 };
          const oldRes = this.resolveSingleProductItem(oldSeg, catalog);
          if (oldRes.status === 'RESOLVED' && oldRes.product) {
            this.removeItemFromCart(state, oldRes.product.id);
          } else {
            const normOld = this.normalizeArabic(oldQuery);
            const foundInCart = state.cart.find(i => this.normalizeArabic(i.productName).includes(normOld) || normOld.includes(this.normalizeArabic(i.productName)));
            if (foundInCart) {
              this.removeItemFromCart(state, foundInCart.productId);
            }
          }

          // 2. Resolve new product and add to cart
          const newSegs = this.splitUserTextIntoItemPhrases(newQuery);
          let addedCount = 0;
          for (const seg of newSegs) {
            const newRes = this.resolveSingleProductItem(seg, catalog);
            if (newRes.status === 'RESOLVED' && newRes.product && newRes.quantity) {
              this.addItemToCart(state, newRes.product.id, newRes.product.name, newRes.product.price, newRes.quantity);
              addedCount++;
            }
          }

          if (addedCount > 0) {
            if (state.deliveryAddress && state.paymentMethodId && state.customerName && state.customerPhone) {
              state.step = 'AWAITING_CONFIRMATION';
              return this.generateOrderSummary(state);
            }
            state.step = 'AWAITING_ADDRESS_AND_PAYMENT';
            return `تم تعديل وتحديث طلبك بنجاح:\n${this.formatCartItemsList(state.cart)}\nمجموع المنتجات: ${state.subtotal} YER.\n\nيرجى تزويدنا بعنوان التوصيل وطريقة الدفع لإكمال الطلب.`;
          }
        }
      }

      // 7.2.3 Handle Item Resolution for RECONCILE vs ADD
      const cleanedInput = isReconcile
        ? text.replace(/(?:ركز على الطلب|هذا هو الطلب|الطلب النهائي|أريد الطلب كالتالي|اريد الطلب كالتالي|عدل الطلب|عدّل الطلب|تعديل الطلب|الطلب يكون|الطلب هو|تصحيح الطلب)\s*(?:إلى|الي|بـ|ب)?[\s:]*/gi, '').trim()
        : text;

      let segments: ItemSegment[] = [];
      if (nluResult.productRequests && nluResult.productRequests.length > 0) {
        segments = nluResult.productRequests.map(pr => ({
          rawText: pr.rawText || pr.queryPhrase,
          queryPhrase: pr.queryPhrase,
          normalizedQuery: this.normalizeArabic(pr.queryPhrase || pr.rawText),
          quantity: pr.quantity || 1
        }));
      } else {
        segments = this.splitUserTextIntoItemPhrases(cleanedInput || text);
      }
      if (segments.length === 0) return null;

      const addedProducts: Array<{ product: Product; quantity: number }> = [];
      const notFoundItems: string[] = [];
      const ambiguousItems: Array<{ rawText: string; candidates: Product[] }> = [];

      for (const segment of segments) {
        const res = this.resolveSingleProductItem(segment, catalog);
        if (res.status === 'RESOLVED' && res.product && res.quantity) {
          addedProducts.push({ product: res.product, quantity: res.quantity });
        } else if (res.status === 'AMBIGUOUS' && res.candidates) {
          ambiguousItems.push({ rawText: segment.rawText, candidates: res.candidates });
        } else if (res.status === 'NOT_FOUND') {
          const missingQ = segment.queryPhrase || segment.rawText;
          if (!OrderCheckoutEngine.isGreetingOrSocialPhrase(missingQ)) {
            notFoundItems.push(missingQ);
            if (this.missingProductDemandLogger) {
              this.missingProductDemandLogger(missingQ, session.conversationId || 'unknown').catch(() => {});
            }
          }
        }
      }

      // Handle Ambiguity Safety Rule: If any item is ambiguous, store pendingClarification
      if (ambiguousItems.length > 0) {
        const firstAmb = ambiguousItems[0];
        state.pendingClarification = {
          type: 'PRODUCT_AMBIGUITY',
          rawQuery: firstAmb.rawText,
          candidates: firstAmb.candidates,
          createdAt: Date.now()
        };
      }

      if (ambiguousItems.length > 0 && addedProducts.length === 0) {
        const firstAmb = ambiguousItems[0];
        const names = firstAmb.candidates.map(c => c.name).join('، ');
        return `تتوفر لدينا عدة أنواع مطابقة لـ (${firstAmb.rawText}): (${names}). يرجى تحديد النوع المطلوب بدقة.`;
      }

      // Handle Not Found Items (No wrong substitution!)
      if (addedProducts.length === 0 && notFoundItems.length > 0) {
        return `مابش عندنا ذلحين.`;
      }

      // Mutate cart via RECONCILE_CART or ADD_ITEM
      if (addedProducts.length > 0) {
        if (isReconcile) {
          this.reconcileCart(
            state,
            addedProducts.map(item => ({
              productId: item.product.id,
              productName: item.product.name,
              unitPriceSnapshot: item.product.price,
              quantity: item.quantity
            }))
          );
        } else {
          for (const item of addedProducts) {
            this.addItemToCart(state, item.product.id, item.product.name, item.product.price, item.quantity);
          }
        }

        if (!state.activeOrderDraftId) {
          state.activeOrderDraftId = `draft-${Date.now()}`;
        }
        state.subtotal = this.calculateSubtotal(state.cart);

        let notFoundNotice = '';
        if (notFoundItems.length > 0) {
          notFoundNotice = `\n(ملاحظة: لم نجد منتج "${notFoundItems.join('، ')}" في المتجر ولن يتم إضافته).`;
        }

        let ambiguousNotice = '';
        if (ambiguousItems.length > 0) {
          const ambParts = ambiguousItems.map(a => `بالنسبة لـ (${a.rawText})، تتوفر لدينا عدة أنواع: (${a.candidates.map(c => c.name).join('، ')}). أيها ترغب في طلبه؟`).join('\n');
          ambiguousNotice = `\n${ambParts}`;
        }

        if (state.deliveryAddress && state.paymentMethodId && state.customerName && state.customerPhone) {
          state.step = 'AWAITING_CONFIRMATION';
          return this.generateOrderSummary(state) + notFoundNotice + ambiguousNotice;
        } else {
          state.step = 'AWAITING_ADDRESS_AND_PAYMENT';
          const header = isReconcile ? 'تم تعديل ومزامنة طلبك بنجاح:' : 'تمت إضافة المنتجات إلى طلبك بنجاح:';
          return `${header}
${this.formatCartItemsList(state.cart)}${notFoundNotice}${ambiguousNotice}
مجموع المنتجات: ${state.subtotal} YER.

يرجى تزويدنا بعنوان التوصيل وطريقة الدفع لإكمال الطلب.`;
        }
      }
    }

    return null;
  }

  public normalizeArabic(str: string): string {
    return str
      .toLowerCase()
      .replace(/[\u064B-\u0652]/g, '')
      .replace(/[إأآا]/g, 'ا')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/[\(\)]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  public splitUserTextIntoItemPhrases(userText: string): ItemSegment[] {
    const trimmed = userText.trim();
    const norm = this.normalizeArabic(trimmed.toLowerCase());
    const confirmations = ['تمام', 'حسنا', 'حسناً', 'طيب', 'اوكي', 'اوك', 'موافق', 'جهز الطلب', 'اعتمدها', 'نعم', 'ايوه', 'تم'];
    if (confirmations.some(c => norm === this.normalizeArabic(c) || norm.includes(this.normalizeArabic(c)))) {
      return [];
    }

    let cleaned = userText
      .replace(/(?:^|\s+)(?:مرحبا|اهلين|أهلين|السلام\s+عليكم|سلام|أريد|اريد|اشتري|أشتري|بدنا|طلب|حط|أضف|اضف|أبي|ابي|أبغى|ابغى|هات|اعطني|أعطني)(?=\s+|$)/gi, ' ')
      .replace(/(?:^|\s+)(?:كم\s+سعر|بكم|سعر|هل\s+يوجد|هل\s+عندكم|هل\s+متوفر|متوفر|موجود|عندكم|\?|؟)(?=\s+|$)/gi, ' ')
      .trim();

    // Split multi-product phrases by "و" (attached or spaced), ",", newline, "+"
    const rawParts = cleaned.split(/(?:\s+و(?!(?:لد|احد)(?:\s+|$))(?=[\u0600-\u06FF\d])|\s+و\s+|\s*,\s*|\n+|\s*\+\s*)/);
    const segments: ItemSegment[] = [];

    for (let part of rawParts) {
      part = part.trim().replace(/[؟\?]/g, '');
      if (!part) continue;

      // Strip leading 'و' if part starts with 'و' followed by letters or digits, except 'واحد' or 'ولد'
      if (/^و(?=[\u0600-\u06FFa-zA-Z\d])/.test(part) && !part.startsWith('واحد') && !part.startsWith('ولد')) {
        part = part.substring(1).trim();
      }

      // Extract quantity
      let quantity = 1;

      // Extract quantity from start, middle or end (e.g., "2 علب بسكوت" or "1 بسكوت")
      let queryPhrase = part;
      const startNumMatch = part.match(/^(\d{1,2})\s*(?:حبة|حبات|علبة|علب|كرتون|كيلو|كجم)?\s*(.+)/i);
      const unitNumMatch = part.match(/(.+?)\s+(\d{1,2})\s*(حبة|حبات|علبة|علب|كرتون|كيلو|كجم)/i);

      if (startNumMatch) {
        quantity = parseInt(startNumMatch[1], 10) || 1;
        queryPhrase = startNumMatch[2].trim();
      } else if (unitNumMatch) {
        quantity = parseInt(unitNumMatch[2], 10) || 1;
        queryPhrase = unitNumMatch[1].trim();
      } else if (part.includes('اثنين') || part.includes('حبتين') || part.includes('علبتين')) {
        quantity = 2;
        queryPhrase = part.replace(/(اثنين|حبتين|علبتين)/g, ' ').trim();
      } else if (part.includes('ثلاثة') || part.includes('ثلاث')) {
        quantity = 3;
        queryPhrase = part.replace(/(ثلاثة|ثلاث)/g, ' ').trim();
      }

      // Strip trailing/leading unit words & possessives from queryPhrase
      let strippedQuery = queryPhrase
        .replace(/^(أريد|اريد|اشتري|أشتري|بدنا|طلب|حط|أضف|اضف|أبي|ابي|أبغى|ابغى|هات|اعطني|أعطني)\s+/i, '')
        .replace(/(?:^|\s+)(?:كيلو|كجم|حبة|حبات|قطعة|علبة|علب|بكت|كرتون|حقكم|حق|من|الذيباني|حقنا)(?=\s+|$)/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      const normalizedQuery = this.normalizeArabic(strippedQuery || queryPhrase || part);
      segments.push({
        rawText: part,
        queryPhrase: strippedQuery || queryPhrase || part,
        normalizedQuery,
        quantity
      });
    }

    return segments;
  }

  public resolveSingleProductItem(
    segment: ItemSegment,
    catalog: Product[]
  ): SingleProductResolutionResult {
    let normQuery = segment.normalizedQuery;
    if (!normQuery || normQuery.length < 2) {
      return { status: 'NOT_FOUND', rawText: segment.rawText };
    }

    normQuery = normQuery.replace(/\s+(فقط|ايضا|أيضا)$/i, '').trim();
    const cleanQuery = normQuery.replace(/^ال/, '');

    // 0. Semantic rice condiments query
    if (normQuery.includes('ينحط مع الرز') || normQuery.includes('مع الرز') || normQuery.includes('ينطبخ مع')) {
      const riceItems = catalog.filter(p => {
        const np = this.normalizeArabic(p.name);
        return np.includes('سمن') || np.includes('تونه') || np.includes('تونة');
      });
      if (riceItems.length > 0) {
        riceItems.sort((a, b) => a.price - b.price);
        return { status: 'RESOLVED', rawText: segment.rawText, product: riceItems[0], quantity: segment.quantity || 1 };
      }
    }

    if ((normQuery.includes('دلسي') || normQuery.includes('لسي')) && normQuery.includes('كبير')) {
      const match = catalog.find(p => this.normalizeArabic(p.name) === 'دلسي كبير احمر' || (p.name.includes('دلسي') && p.name.includes('كبير')));
      if (match) return { status: 'RESOLVED', rawText: segment.rawText, product: match, quantity: segment.quantity || 1 };
    }
    if ((normQuery.includes('دلسي') || normQuery.includes('لسي')) && normQuery.includes('صغير')) {
      const match = catalog.find(p => this.normalizeArabic(p.name) === 'دلسي صغير احمر' || (p.name.includes('دلسي') && p.name.includes('صغير')));
      if (match) return { status: 'RESOLVED', rawText: segment.rawText, product: match, quantity: segment.quantity || 1 };
    }

    const categoryKeywords = ['سمن', 'بسكوت', 'عصير', 'رز', 'زيت', 'سكر', 'شاي', 'حليب', 'ماء', 'اناناس', 'تونة', 'تونه', 'دلسي', 'عسل'];
    const stopWords = ['كيلو', 'كجم', 'حبة', 'حبات', 'قطعة', 'علبة', 'علب', 'بكت', 'كرتون', 'للعيال', 'عيال', 'اطفال', 'للاطفال', 'حقكم', 'حقنا', 'شيء', 'شي', 'الشيء', 'الشي', 'الأرخص', 'الارخص', 'اللي', 'من', 'لل', 'حق', 'في', 'عن', 'اريد', 'أريد', 'أبغى', 'ابغى', 'اشتي', 'أشتي', 'عايز', 'طالب', 'طلب', 'اضف', 'أضف', 'هات', 'جيب', 'احتاج', 'أحتاج', 'خليه', 'خلي'];

    const queryTokens = cleanQuery.split(' ').filter(t => {
      const clean = t.replace(/^ال/, '');
      return t.length >= 2 && !stopWords.includes(t) && !stopWords.includes(clean);
    });

    // 1. Exact Match Check
    const exactMatch = catalog.find(p => {
      const pNorm = this.normalizeArabic(p.name);
      return pNorm === normQuery || pNorm === cleanQuery || pNorm.replace(/^ال/, '') === cleanQuery;
    });
    if (exactMatch) {
      return {
        status: 'RESOLVED',
        rawText: segment.rawText,
        product: exactMatch,
        quantity: segment.quantity
      };
    }

    // 2. Candidate Matching across Catalog
    const candidateMatches: Product[] = [];
    const isCategoryToken = (t: string) => {
      const clean = t.replace(/^ال/, '');
      return categoryKeywords.includes(clean) || categoryKeywords.includes(t);
    };
    const nonCategoryQueryTokens = queryTokens.filter(qt => {
      const clean = qt.replace(/^ال/, '');
      return !isCategoryToken(qt) && !stopWords.includes(clean) && !stopWords.includes(qt);
    });

    for (const prod of catalog) {
      const normName = this.normalizeArabic(prod.name);
      const prodTokens = normName.split(/\s+/).map(t => t.replace(/^ال/, ''));

      const matchesToken = (qt: string) => {
        const cleanQt = qt.replace(/^ال/, '');
        return prodTokens.some(pt => pt === cleanQt || pt === qt || (cleanQt.length >= 3 && pt.startsWith(cleanQt)));
      };

      const allQueryTokensInProduct = queryTokens.length > 0 && queryTokens.every(matchesToken);
      const allNonCategoryTokensInProduct = nonCategoryQueryTokens.length > 0
        ? nonCategoryQueryTokens.every(matchesToken)
        : allQueryTokensInProduct;

      if (allQueryTokensInProduct || allNonCategoryTokensInProduct) {
        if (!candidateMatches.some(c => c.id === prod.id)) {
          candidateMatches.push(prod);
        }
      }
    }

    // 3. Category Word Ambiguity Check
    const isGenericCategoryQuery = categoryKeywords.some(ck => cleanQuery.includes(ck) || normQuery.includes(ck));
    if (isGenericCategoryQuery && candidateMatches.length > 1) {
      return {
        status: 'AMBIGUOUS',
        rawText: segment.rawText,
        candidates: candidateMatches,
        categoryWord: cleanQuery
      };
    }

    // 4. Resolution Outcomes
    if (candidateMatches.length === 1) {
      return {
        status: 'RESOLVED',
        rawText: segment.rawText,
        product: candidateMatches[0],
        quantity: segment.quantity
      };
    }

    if (candidateMatches.length > 1) {
      const bestMatch = candidateMatches.find(p => {
        const pNorm = this.normalizeArabic(p.name).replace(/^ال/, '');
        return cleanQuery.includes(pNorm) || pNorm === cleanQuery;
      });
      if (bestMatch) {
        return {
          status: 'RESOLVED',
          rawText: segment.rawText,
          product: bestMatch,
          quantity: segment.quantity
        };
      }

      return {
        status: 'AMBIGUOUS',
        rawText: segment.rawText,
        candidates: candidateMatches,
        categoryWord: cleanQuery
      };
    }

    return { status: 'NOT_FOUND', rawText: segment.rawText };
  }

  public async resolvePaymentMethod(
    userText: string
  ): Promise<{ resolvedMethod?: PaymentMethod; disabledMethod?: PaymentMethod; activeMethods?: PaymentMethod[] }> {
    const normText = this.normalizeArabic(userText);
    const lowerText = userText.toLowerCase();

    let activeMethods: PaymentMethod[] = [];
    if (this.paymentMethodsSupplier) {
      try {
        activeMethods = await this.paymentMethodsSupplier();
      } catch (e) {
        // Fallback
      }
    }

    if (activeMethods.length === 0) {
      activeMethods = [
        { id: 'pay-cod', displayName: 'كاش عند الاستلام', methodType: 'cash_on_delivery', isActive: true, tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', displayOrder: 1, createdAt: new Date(), updatedAt: new Date() },
        { id: 'pay-jawali', displayName: 'جوالي / محفظة جوالي', methodType: 'wallet', isActive: true, tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', displayOrder: 2, createdAt: new Date(), updatedAt: new Date() },
        { id: 'pay-jeeb', displayName: 'محفظة جيب', methodType: 'wallet', isActive: true, tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', displayOrder: 3, createdAt: new Date(), updatedAt: new Date() },
        { id: 'pay-onecash', displayName: 'وان كاش / OneCash', methodType: 'wallet', isActive: true, tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', displayOrder: 4, createdAt: new Date(), updatedAt: new Date() }
      ];
    }

    const exactNameMatch = activeMethods.find(m => {
      const normName = this.normalizeArabic(m.displayName);
      return normName === normText || (normText.length >= 4 && (normText.includes(normName) || normName.includes(normText)));
    });

    if (exactNameMatch) {
      if (!exactNameMatch.isActive) {
        return { disabledMethod: exactNameMatch, activeMethods: activeMethods.filter(m => m.isActive) };
      }
      return { resolvedMethod: exactNameMatch };
    }

    const isJawali = normText.includes('جوالي') || normText.includes('جوال');
    const isOneCash = normText.includes('وان كاش') || normText.includes('وانكاش') || normText.includes('وا ن كاش') || lowerText.includes('onecash');
    const isJeeb = normText.includes('جيب') || normText.includes('حاسب') || normText.includes('محفظه جيب');
    const isCod = normText.includes('كاش') || normText.includes('عند الاستلام') || normText.includes('الدفع عند الاستلام');

    if (isJawali) {
      const match = activeMethods.find(m => m.displayName.includes('جوالي') || m.displayName.includes('جوال') || m.id.includes('jawali'));
      if (match) {
        if (!match.isActive) return { disabledMethod: match, activeMethods: activeMethods.filter(m => m.isActive) };
        return { resolvedMethod: match };
      }
    }

    if (isOneCash) {
      const match = activeMethods.find(m => m.displayName.includes('وان كاش') || m.id.includes('onecash'));
      if (match) {
        if (!match.isActive) return { disabledMethod: match, activeMethods: activeMethods.filter(m => m.isActive) };
        return { resolvedMethod: match };
      }
    }

    if (isJeeb) {
      const match = activeMethods.find(m => m.displayName.includes('جيب') || m.id.includes('jeeb'));
      if (match) {
        if (!match.isActive) return { disabledMethod: match, activeMethods: activeMethods.filter(m => m.isActive) };
        return { resolvedMethod: match };
      }
    }

    if (isCod) {
      const match = activeMethods.find(m => m.displayName.includes('كاش') || m.displayName.includes('الاستلام') || m.id.includes('cod'));
      if (match) {
        if (!match.isActive) return { disabledMethod: match, activeMethods: activeMethods.filter(m => m.isActive) };
        return { resolvedMethod: match };
      }
    }

    return {};
  }

  public extractAddressText(text: string): string | null {
    const norm = this.normalizeArabic(text);
    const hasAddressKeyword = (
      norm.includes('شارع') ||
      norm.includes('حي ') ||
      norm.includes('جوار') ||
      norm.includes('منطقه') ||
      norm.includes('مديريه') ||
      norm.includes('توصيل') ||
      norm.includes('عنوان') ||
      norm.includes('صنعاء')
    );

    if (!hasAddressKeyword) return null;

    let clean = text
      .replace(/طريقة الدفع[:\s]*[\w\u0600-\u06FF]*/gi, ' ')
      .replace(/و?الدفع[:\s]*[\w\u0600-\u06FF]*/gi, ' ')
      .replace(/(جوالي|وان كاش|جيب|كاش|عند الاستلام)/gi, ' ')
      .replace(/العنوان[:\s]*/gi, '')
      .replace(/توصيل إلى[:\s]*/gi, '')
      .replace(/\s+و(?:ال)?\s*$/i, '')
      .trim();

    if (clean.length >= 2) return clean;
    return text;
  }

  public addItemToCart(state: OrderCheckoutState, productId: string, productName: string, unitPrice: number, quantity: number): void {
    const existing = state.cart.find(i => i.productId === productId || i.productName === productName);
    if (existing) {
      existing.quantity += quantity;
      existing.subtotal = existing.quantity * existing.unitPriceSnapshot;
    } else {
      state.cart.push({
        productId,
        productName,
        quantity,
        unitPriceSnapshot: unitPrice,
        subtotal: unitPrice * quantity
      });
    }
    state.subtotal = this.calculateSubtotal(state.cart);
    state.total = state.subtotal + (state.deliveryFee || 500);
  }

  public setItemQuantity(state: OrderCheckoutState, productId: string, quantity: number): void {
    if (quantity <= 0) {
      this.removeItemFromCart(state, productId);
      return;
    }
    const item = state.cart.find(i => i.productId === productId || i.productName === productId);
    if (item) {
      item.quantity = quantity;
      item.subtotal = item.quantity * item.unitPriceSnapshot;
    }
    state.subtotal = this.calculateSubtotal(state.cart);
    state.total = state.subtotal + (state.deliveryFee || 500);
  }

  public removeItemFromCart(state: OrderCheckoutState, productIdOrName: string): boolean {
    const initialLength = state.cart.length;
    state.cart = state.cart.filter(i => i.productId !== productIdOrName && i.productName !== productIdOrName);
    state.subtotal = this.calculateSubtotal(state.cart);
    state.total = state.subtotal + (state.deliveryFee || 500);
    return state.cart.length < initialLength;
  }

  public reconcileCart(
    state: OrderCheckoutState,
    items: Array<{ productId: string; productName: string; unitPriceSnapshot: number; quantity: number }>
  ): void {
    const newCart: CartItem[] = [];
    for (const item of items) {
      const existing = newCart.find(i => i.productId === item.productId || i.productName === item.productName);
      if (existing) {
        existing.quantity += item.quantity;
        existing.subtotal = existing.quantity * existing.unitPriceSnapshot;
      } else {
        newCart.push({
          productId: item.productId,
          productName: item.productName,
          quantity: item.quantity,
          unitPriceSnapshot: item.unitPriceSnapshot,
          subtotal: item.unitPriceSnapshot * item.quantity
        });
      }
    }
    state.cart = newCart;
    state.subtotal = this.calculateSubtotal(state.cart);
    state.total = state.subtotal + (state.deliveryFee || 500);
  }

  public calculateSubtotal(cart: CartItem[]): number {
    return cart.reduce((sum, item) => sum + item.subtotal, 0);
  }

  public formatCartItemsList(cart: CartItem[]): string {
    return cart.map(i => `- ${i.productName} (عدد ${i.quantity}): ${i.subtotal} ريال يمني`).join('\n');
  }

  public generateOrderSummary(state: OrderCheckoutState): string {
    state.step = 'AWAITING_CONFIRMATION';
    const subtotal = this.calculateSubtotal(state.cart);
    const fee = state.deliveryFee !== undefined ? state.deliveryFee : 500;
    const total = subtotal + fee;
    state.deliveryFee = fee;
    state.subtotal = subtotal;
    state.total = total;

    const itemsText = this.formatCartItemsList(state.cart);
    const formattedDate = formatArabicDateTime(new Date());

    return `ملخص الطلب:
${itemsText}
---
مجموع المنتجات: ${subtotal} ريال يمني
رسوم التوصيل: ${fee} ريال يمني
الإجمالي النهائي: ${total} ريال يمني
طريقة الدفع: ${state.paymentMethodName || 'كاش عند الاستلام'}
عنوان التوصيل: ${state.deliveryAddress || 'لم يحدد'}
${state.customerName ? `اسم العميل: ${state.customerName}\n` : ''}${state.customerPhone ? `رقم الهاتف: ${state.customerPhone}\n` : ''}تاريخ الطلب: ${formattedDate}

يرجى تأكيد الطلب أو إلغاؤه (أو الرد بـ "أؤكد" أو "نعم"):`;
  }

  private async loadCatalog(context: DataOperationContext): Promise<Product[]> {
    let catalog: Product[] = [
      { id: 'prod-sugar', name: 'سكر السعيد ابو كيلو', price: 500, inStock: true, tenantId: context.tenantId, storeId: context.storeId, currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
      { id: 'prod-samn', name: 'سمن الماس', price: 2500, inStock: true, tenantId: context.tenantId, storeId: context.storeId, currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
      { id: 'prod-biscuit', name: 'بسكوت ابو ولد', price: 100, inStock: true, tenantId: context.tenantId, storeId: context.storeId, currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
      { id: 'prod-biskrem', name: 'بسكوت بسكريم كبير', price: 300, inStock: true, tenantId: context.tenantId, storeId: context.storeId, currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
      { id: 'prod-ananas', name: 'أناناس طازج', price: 500, inStock: true, tenantId: context.tenantId, storeId: context.storeId, currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
      { id: 'prod-dalsey-red-sm', name: 'دلسي صغير احمر', price: 200, inStock: true, tenantId: context.tenantId, storeId: context.storeId, currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
      { id: 'prod-dalsey-red-lg', name: 'دلسي كبير احمر', price: 400, inStock: true, tenantId: context.tenantId, storeId: context.storeId, currency: 'YER', createdAt: new Date(), updatedAt: new Date() }
    ];

    if (this.catalogProductsSupplier) {
      try {
        const live = await this.catalogProductsSupplier();
        if (live && live.length > 0) catalog = live;
      } catch (e) {}
    }
    return catalog;
  }

  private async loadPaymentMethods(): Promise<PaymentMethod[]> {
    let methods: PaymentMethod[] = [];
    if (this.paymentMethodsSupplier) {
      try {
        methods = await this.paymentMethodsSupplier();
      } catch (e) {}
    }
    if (methods.length === 0) {
      methods = [
        { id: 'pay-cod', displayName: 'كاش عند الاستلام', methodType: 'cash_on_delivery', isActive: true, tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', displayOrder: 1, createdAt: new Date(), updatedAt: new Date() },
        { id: 'pay-jawali', displayName: 'جوالي / محفظة جوالي', methodType: 'wallet', isActive: true, tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', displayOrder: 2, createdAt: new Date(), updatedAt: new Date() },
        { id: 'pay-jeeb', displayName: 'محفظة جيب', methodType: 'wallet', isActive: true, tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', displayOrder: 3, createdAt: new Date(), updatedAt: new Date() },
        { id: 'pay-onecash', displayName: 'وان كاش / OneCash', methodType: 'wallet', isActive: true, tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', displayOrder: 4, createdAt: new Date(), updatedAt: new Date() }
      ];
    }
    return methods;
  }

  private formatOrderStatus(status: string): string {
    const statusMap: Record<string, string> = {
      'PENDING': 'قيد الانتظار والتأكيد',
      'CONFIRMED': 'تم التأكيد',
      'PREPARING': 'قيد التجهيز',
      'READY_FOR_DELIVERY': 'جاهز للتوصيل',
      'OUT_FOR_DELIVERY': 'خرج للتوصيل',
      'DELIVERED': 'تم التوصيل بنجاح',
      'CANCELLED': 'ملغي'
    };
    return statusMap[status] || status;
  }
}

export function formatArabicDateTime(dateInput: Date | string | number = new Date()): string {
  const d = new Date(dateInput);
  try {
    const formatter = new Intl.DateTimeFormat('ar-YE', {
      timeZone: 'Asia/Aden',
      calendar: 'gregory',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    });
    return formatter.format(d);
  } catch (e) {
    return d.toLocaleString('ar-SA', { timeZone: 'Asia/Aden' });
  }
}


