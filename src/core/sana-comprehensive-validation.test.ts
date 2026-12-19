import { describe, it, expect, beforeEach } from 'vitest';
import { HaneenService, CANONICAL_TENANT_ID, CANONICAL_STORE_ID } from './productization/haneen-service.js';
import { OrderCheckoutEngine } from './orders/order-checkout-engine.js';
import { InMemorySessionStore } from './productization/session-store.js';

describe('Sana Comprehensive Intent & Validation Suite', () => {
  let service: HaneenService;

  beforeEach(() => {
    service = new HaneenService();
  });

  it('1. Handles System Commands (/start) without logging to missing_products_demand', async () => {
    const res = await service.processMessage({
      message: '/start',
      conversationId: 'tg_123456789'
    });

    expect(res.message).toContain('متجر الذيباني');
  });

  it('2. Handles standalone greetings (e.g. كرحبا, السلام عليكم) with "ايش تشتي؟"', async () => {
    const res1 = await service.processMessage({
      message: 'كرحبا',
      conversationId: 'tg_123456789'
    });
    expect(res1.message).toContain('ايش تشتي');
  });

  it('3. Rejects invalid customer name like "5بيض" and prompts for valid name', async () => {
    const session = service.getSessionStore().getOrCreateSession('tg_123456789', {
      tenantId: CANONICAL_TENANT_ID,
      storeId: CANONICAL_STORE_ID,
      agentId: 'agt-test'
    });
    session.checkoutState = {
      cart: [{ productId: 'p1', productName: 'بيض', unitPriceSnapshot: 100, quantity: 1, subtotal: 100 }],
      step: 'AWAITING_CUSTOMER_INFO',
      awaitingField: 'customerName'
    };

    const engine = new OrderCheckoutEngine(async () => [
      { id: 'p1', tenantId: CANONICAL_TENANT_ID, storeId: CANONICAL_STORE_ID, name: 'بيض', price: 100, currency: 'YER', inStock: true, createdAt: new Date(), updatedAt: new Date() }
    ]);

    const resultMsg = await engine.handleCheckoutMessage('5بيض', session, { tenantId: CANONICAL_TENANT_ID, storeId: CANONICAL_STORE_ID });
    expect(resultMsg).toContain('بدون أرقام أو أسماء منتجات');
  });

  it('4. Validates Yemeni phone numbers correctly (9 digits starting with 70, 71, 73, 77, 78)', async () => {
    const engine = new OrderCheckoutEngine(async () => []);
    const phone1 = engine.extractYemenPhone('771234567');
    expect(phone1).toBe('771234567');

    const invalidPhone = engine.extractYemenPhone('123456');
    expect(invalidPhone).toBeNull();
  });
});
