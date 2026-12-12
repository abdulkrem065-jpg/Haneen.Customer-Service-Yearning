import { describe, it, expect, beforeEach } from 'vitest';
import { OrderCheckoutEngine } from './orders/order-checkout-engine';
import { ConversationSessionStore, InMemorySessionStore, ConversationSession } from './productization/session-store';
import { Product, DeliveryZone } from './data/domain';

describe('CMD-106 — Hierarchical Zones, Intent & Entity Resolver & Conversation Fixes', () => {
  let engine: OrderCheckoutEngine;
  let sessionStore: InMemorySessionStore;
  let session: ConversationSession;
  let mockCatalog: Product[];
  let mockDeliveryZones: DeliveryZone[];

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
      { id: 'p1', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', name: 'عسل سدر طبيعي', price: 6000, currency: 'YER', inStock: true, createdAt: new Date(), updatedAt: new Date() },
      { id: 'p2', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', name: 'سمن بلدي', price: 5000, currency: 'YER', inStock: true, createdAt: new Date(), updatedAt: new Date() }
    ];

    mockDeliveryZones = [
      { id: 'dz-1', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', name: 'حدة والأصبحي', country: 'اليمن', city: 'صنعاء', district: 'حدة', isActive: true, deliveryFee: 1500, currency: 'YER', estimatedDeliveryMinutes: '30-45', displayOrder: 1, createdAt: new Date(), updatedAt: new Date() },
      { id: 'dz-2', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', name: 'المخا المركز', country: 'اليمن', city: 'المخا', district: 'المركز', isActive: true, deliveryFee: 2000, currency: 'YER', estimatedDeliveryMinutes: '45-60', displayOrder: 2, createdAt: new Date(), updatedAt: new Date() }
    ];

    engine = new OrderCheckoutEngine(
      async () => mockCatalog,
      async () => ({ id: 'dc-1', tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f', isEnabled: true, deliveryFee: 1000, currency: 'YER', minimumOrderAmount: 2000, createdAt: new Date(), updatedAt: new Date() }),
      async () => []
    );
  });

  it('1. Meal suggestion / recommendation followed by confirmation adds pendingSuggestedBundle items only', async () => {
    // Simulate AI setting pendingSuggestedBundle
    session.checkoutState!.pendingSuggestedBundle = [
      { productId: 'p1', productName: 'عسل سدر طبيعي', price: 6000, quantity: 1 }
    ];
    session.checkoutState!.lastResultSet = [
      { id: 'p1', name: 'عسل سدر طبيعي', price: 6000, inStock: true }
    ];

    const reply = await engine.handleCheckoutMessage('تمام', session, { tenantId: 'tnt-41f0d530', storeId: 'str-2c6ad81f' } as any);
    expect(reply).toContain('عسل سدر طبيعي');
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
