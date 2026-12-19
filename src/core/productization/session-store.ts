export interface ChatMessageItem {
  id: string;
  text: string;
  sender: 'USER' | 'AGENT';
  timestamp: Date;
}

export interface CartItem {
  productId: string;
  productName: string;
  quantity: number;
  unitPriceSnapshot: number;
  subtotal: number;
}

export type CheckoutStep =
  | 'NO_ORDER'
  | 'DRAFT_ITEMS'
  | 'AWAITING_ADDRESS_AND_PAYMENT'
  | 'AWAITING_CUSTOMER_INFO'
  | 'AWAITING_CONFIRMATION'
  | 'ORDER_CREATING'
  | 'ORDER_CREATED'
  | 'ORDER_STATUS_TRACKING'
  | 'REQUIRES_HUMAN'
  | 'SHOPPING'
  | 'CART'
  | 'ADDRESS'
  | 'PAYMENT'
  | 'SUMMARY'
  | 'CONFIRMED';

export interface PendingClarificationState {
  type: 'PRODUCT_AMBIGUITY' | 'ADDRESS_AMBIGUITY' | 'PAYMENT_AMBIGUITY';
  rawQuery?: string;
  targetEntity?: string;
  category?: string;
  candidates?: Array<{ id: string; name: string; price: number; inStock?: boolean; tenantId?: string; storeId?: string; currency?: string; createdAt?: Date; updatedAt?: Date }>;
  originalRequest?: {
    rawText: string;
    queryPhrase: string;
    quantity: number;
    category?: string;
  };
  createdAt: number;
}

export interface OrderCheckoutState {
  activeOrderDraftId?: string;
  cart: CartItem[];
  deliveryAddress?: string;
  customerName?: string;
  customerPhone?: string;
  paymentMethodId?: string;
  paymentMethodName?: string;
  subtotal?: number;
  deliveryFee?: number;
  total?: number;
  step: CheckoutStep;
  lastOfferedProduct?: {
    id: string;
    name: string;
    price: number;
  };
  pendingClarification?: PendingClarificationState;
  createdOrderId?: string;
  idempotencyToken?: string;
  awaitingField?: string;

  // CMD-105 Context Manager Extensions (No parallel memory architecture)
  currentIntent?: string;
  lastAssistantQuestion?: string;
  lastResolvedProducts?: Array<{ id: string; name: string; price: number }>;
  lastResultSet?: Array<{ id: string; name: string; price: number; inStock?: boolean }>;
  lastUserProductReferences?: Array<{ id: string; name: string; price: number }>;
  loyaltyTier?: string;
  discountPercent?: number;
  freeDelivery?: boolean;
  pendingSuggestedBundle?: Array<{ productId: string; productName: string; price: number; quantity: number }>;
}

export interface ConversationSession {
  conversationId: string;
  tenantId: string;
  storeId: string;
  agentId: string;
  messages: ChatMessageItem[];
  createdAt: Date;
  updatedAt: Date;
  status: 'ACTIVE' | 'REQUIRES_HUMAN' | 'CLOSED';
  handoffState?: {
    reason: string;
    requestedAt: Date;
    orderContext?: {
      orderId?: string;
      items: CartItem[];
      subtotal: number;
      deliveryFee: number;
      total: number;
      paymentMethod?: string;
      deliveryAddress?: string;
    };
  };
  leadState?: {
    name?: string;
    phone?: string;
    serviceType?: string;
    email?: string;
    userConfirmed: boolean;
    status: 'PENDING' | 'CONFIRMED';
  };
  checkoutState?: OrderCheckoutState;
  activeOrderId?: string;
  loyaltyTier?: string;
  discountPercent?: number;
  freeDelivery?: boolean;
  welcomed?: boolean;
  customerPhone?: string;
  customerName?: string;
}

export interface SessionStoreOptions {
  maxSessions?: number;
  sessionTtlMs?: number;
  maxMessagesPerSession?: number;
}

export class InMemorySessionStore {
  private sessions: Map<string, ConversationSession> = new Map();
  private maxSessions: number;
  private sessionTtlMs: number;
  private maxMessagesPerSession: number;

  constructor(options?: SessionStoreOptions) {
    this.maxSessions = options?.maxSessions ?? 1000;
    this.sessionTtlMs = options?.sessionTtlMs ?? 24 * 60 * 60 * 1000; // 24 hours default TTL
    this.maxMessagesPerSession = options?.maxMessagesPerSession ?? 100; // Max 100 messages per session
  }

  public getSession(conversationId: string, context?: { tenantId: string; storeId: string; agentId?: string }): ConversationSession | undefined {
    this.cleanupExpiredSessions();
    let session = this.sessions.get(conversationId);
    if (!session && context) {
      session = this.getOrCreateSession(conversationId, {
        tenantId: context.tenantId,
        storeId: context.storeId,
        agentId: context.agentId || 'agt-c93183d5'
      });
    }
    return session;
  }

  public getOrCreateSession(
    conversationId: string,
    context: { tenantId: string; storeId: string; agentId: string }
  ): ConversationSession {
    this.cleanupExpiredSessions();
    let session = this.sessions.get(conversationId);

    if (!session) {
      // Evict oldest session if max limit reached
      if (this.sessions.size >= this.maxSessions) {
        this.evictOldestSession();
      }

      session = {
        conversationId,
        tenantId: context.tenantId,
        storeId: context.storeId,
        agentId: context.agentId,
        messages: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: 'ACTIVE'
      };
      this.sessions.set(conversationId, session);
    }

    return session;
  }

  public updateSession(session: ConversationSession): void {
    session.updatedAt = new Date();
    this.sessions.set(session.conversationId, session);
  }

  public addMessage(conversationId: string, message: ChatMessageItem): ConversationSession | undefined {
    const session = this.getSession(conversationId);
    if (session) {
      session.messages.push(message);
      if (session.messages.length > this.maxMessagesPerSession) {
        session.messages = session.messages.slice(-this.maxMessagesPerSession);
      }
      session.updatedAt = new Date();
      this.sessions.set(conversationId, session);
    }
    return session;
  }

  public cleanupExpiredSessions(): number {
    const now = Date.now();
    let expiredCount = 0;

    for (const [id, session] of this.sessions.entries()) {
      if (now - new Date(session.updatedAt).getTime() > this.sessionTtlMs) {
        this.sessions.delete(id);
        expiredCount++;
      }
    }

    return expiredCount;
  }

  private evictOldestSession(): void {
    let oldestId: string | null = null;
    let oldestTime = Infinity;

    for (const [id, session] of this.sessions.entries()) {
      const time = new Date(session.updatedAt).getTime();
      if (time < oldestTime) {
        oldestTime = time;
        oldestId = id;
      }
    }

    if (oldestId) {
      this.sessions.delete(oldestId);
    }
  }

  public get ActiveSessionCount(): number {
    return this.sessions.size;
  }

  public clear(): void {
    this.sessions.clear();
  }
}

export class ConversationSessionStore {
  private static instance: InMemorySessionStore | null = null;

  public static getInstance(options?: SessionStoreOptions): InMemorySessionStore {
    if (!ConversationSessionStore.instance) {
      ConversationSessionStore.instance = new InMemorySessionStore(options);
    }
    return ConversationSessionStore.instance;
  }

  public static resetInstance(): void {
    if (ConversationSessionStore.instance) {
      ConversationSessionStore.instance.clear();
    }
    ConversationSessionStore.instance = null;
  }
}
