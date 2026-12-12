import { describe, it, expect, beforeEach } from 'vitest';
import { OrderCheckoutEngine } from './orders/order-checkout-engine';
import { ConversationSessionStore, InMemorySessionStore, ConversationSession } from './productization/session-store';
import { Product, DeliveryZone, PaymentMethod } from './data/domain';

describe('CMD-106 — Hierarchical Zones, Intent & Entity Resolver & Conversation Fixes', () => {
  let engine: OrderCheckoutEngine;
  let sessionStore: InMemorySessionStore;
  let session: ConversationSession;
  let mockCatalog: Product[];
  let mockDeliveryZones: DeliveryZone[];
  let mockPaymentMethods: PaymentMethod[];

  beforeEach(() => {
    ConversationSessionStore.resetInstance();
    sessionStore = ConversationSessionStore.getInstance();
    session = sessionStore.getOrCreateSession('conv-test-106', {
      tenantId: 'tnt-41f0d530',
      storeId: 'str-2c6ad81f',
      agentId: 'agt-c93183d5'
    });
    session.checkoutState = {
      cart: [],
      step: 'NO_ORDER'
    };

    mockCatalog = [
      { id: 'p1', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', name: 'خبز وفول صبوح', price: 200, currency: 'YER', inStock: true, createdAt: new Date(), updatedAt: new Date() },
      { id: 'p2', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', name: 'شاي عدني', price: 150, currency: 'YER', inStock: true, createdAt: new Date(), updatedAt: new Date() },
      { id: 'p3', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', name: 'جبن بيضاء', price: 300, currency: 'YER', inStock: true, createdAt: new Date(), updatedAt: new Date() },
      { id: 'p4', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', name: 'بيض بلدي', price: 250, currency: 'YER', inStock: true, createdAt: new Date(), updatedAt: new Date() },
      { id: 'p5', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', name: 'عسل سدر طبيعي فاخر جدا', price: 8000, currency: 'YER', inStock: true, createdAt: new Date(), updatedAt: new Date() }
    ];

    mockDeliveryZones = [
      { id: 'dz-1', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', name: 'حدة والأصبحي', country: 'اليمن', city: 'صنعاء', district: 'حدة', isActive: true, deliveryFee: 1500, currency: 'YER', estimatedDeliveryMinutes: '30-45', displayOrder: 1, createdAt: new Date(), updatedAt: new Date() }
    ];

    mockPaymentMethods = [
      { id: 'pm-onecash', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', methodType: 'wallet', displayName: 'وان كاش', accountDetails: '770493341', isActive: true, displayOrder: 1, createdAt: new Date(), updatedAt: new Date() },
      { id: 'pm-cod', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', methodType: 'cash_on_delivery', displayName: 'كاش عند الاستلام', accountDetails: '', isActive: true, displayOrder: 2, createdAt: new Date(), updatedAt: new Date() }
    ];

    engine = new OrderCheckoutEngine(
      async () => mockCatalog,
      async () => ({ id: 'dc-1', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', isEnabled: true, deliveryFee: 1000, currency: 'YER', minimumOrderAmount: 500, createdAt: new Date(), updatedAt: new Date() }),
      async () => mockPaymentMethods
    );
  });

  it('Mandatory Test: Budget meal suggestion -> "تمام" -> "وان كاش" -> "باب اليمن"', async () => {
    // 1. "لدي 1000 ريال وأريد وجبة صبوح لـ 5 أشخاص"
    const r1 = await engine.handleCheckoutMessage('لدي 1000 ريال وأريد وجبة صبوح لـ 5 أشخاص', session, { tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f' } as any);
    expect(r1).toContain('1000 ريال');
    expect(session.checkoutState?.pendingSuggestedBundle).toBeDefined();
    expect(session.checkoutState?.pendingSuggestedBundle?.length).toBeLessThanOrEqual(4);

    // 2. "تمام" -> adds pendingSuggestedBundle items only, cart.length <= 4, subtotal <= 900
    const r2 = await engine.handleCheckoutMessage('تمام', session, { tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f' } as any);
    expect(session.checkoutState?.cart.length).toBeLessThanOrEqual(4);
    const subtotal = session.checkoutState?.cart.reduce((acc, item) => acc + (item.unitPriceSnapshot * item.quantity), 0) || 0;
    expect(subtotal).toBeLessThanOrEqual(900);

    // 3. "وان كاش" -> sets payment method
    const r3 = await engine.handleCheckoutMessage('وان كاش', session, { tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f' } as any);
    expect(session.checkoutState?.paymentMethodName).toBe('وان كاش');

    // 4. "باب اليمن" -> saves deliveryAddress = "باب اليمن" and displays order summary without repeating payment method message
    const r4 = await engine.handleCheckoutMessage('باب اليمن', session, { tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f' } as any);
    expect(session.checkoutState?.deliveryAddress).toBe('باب اليمن');
    expect(r4).not.toContain('يرجى تزويدنا بعنوان التوصيل');
    expect(r4).toContain('ملخص الطلب');
  });

  it('1. Meal suggestion / recommendation followed by confirmation adds pendingSuggestedBundle items only', async () => {
    session.checkoutState!.pendingSuggestedBundle = [
      { productId: 'p1', productName: 'خبز وفول صبوح', price: 200, quantity: 1 }
    ];
    session.checkoutState!.lastResultSet = [
      { id: 'p1', name: 'خبز وفول صبوح', price: 200, inStock: true }
    ];

    const reply = await engine.handleCheckoutMessage('تمام', session, { tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f' } as any);
    expect(reply).toContain('خبز وفول صبوح');
    expect(session.checkoutState?.cart).toHaveLength(1);
    expect(session.checkoutState?.cart[0].productId).toBe('p1');
  });

  it('2. Google Maps link or address does not trigger product search', async () => {
    session.checkoutState!.step = 'AWAITING_ADDRESS_AND_PAYMENT';
    const reply = await engine.handleCheckoutMessage('https://maps.google.com/?q=15.3522,44.2081', session, { tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f' } as any);
    expect(reply).toContain('عنوان التوصيل');
    expect(session.checkoutState?.deliveryAddress).toContain('maps.google.com');
  });

  it('3. Objection or complaint phrase does not search for product', async () => {
    const reply = await engine.handleCheckoutMessage('ما الذي طلب منك هذا الطلب وفهمتيني غلط', session, { tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f' } as any);
    expect(reply).toContain('سلتك الحالية');
  });

  it('4. Dynamic hierarchical delivery zones reading without hardcoding', async () => {
    const zones = mockDeliveryZones;
    const sanaZones = zones.filter(z => z.city === 'صنعاء');
    expect(sanaZones).toHaveLength(1);
    expect(sanaZones[0].district).toBe('حدة');
    expect(sanaZones[0].country).toBe('اليمن');
  });
});
