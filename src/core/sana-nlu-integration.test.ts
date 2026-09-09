import { describe, it, expect, beforeEach } from 'vitest';
import { OrderCheckoutEngine, ActionGuard } from './orders/order-checkout-engine';
import { UniversalLanguageUnderstandingProvider } from './nlu/language-understanding';
import { ConversationSession } from './productization/session-store';
import { DataOperationContext } from './data/provider';
import { Product } from './data/domain';

const context: DataOperationContext = {
  tenantId: 'tnt-test',
  storeId: 'str-test'
};

const mockCatalog: Product[] = [
  { id: 'prod-sugar', name: 'سكر السعيد ابو كيلو', price: 500, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-samn', name: 'سمن الماس', price: 2500, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-biscuit', name: 'بسكوت ابو ولد', price: 100, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-dalsey-red-sm', name: 'دلسي صغير احمر', price: 200, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-dalsey-red-lg', name: 'دلسي كبير احمر', price: 400, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-honey-sm', name: 'عسل أفريقيا (صغير)', price: 1200, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-honey-md', name: 'عسل أفريقيا (وسط)', price: 2500, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() }
];

function createTestSession(id: string): ConversationSession {
  return {
    conversationId: id,
    tenantId: 'tnt-test',
    storeId: 'str-test',
    agentId: 'sana-agent',
    status: 'ACTIVE',
    messages: [],
    createdAt: new Date(),
    updatedAt: new Date(),
    checkoutState: {
      cart: [],
      step: 'NO_ORDER'
    }
  };
}

describe('Sana NLU Integration & Universal Interpretation Authority Tests', () => {
  let engine: OrderCheckoutEngine;
  let nluProvider: UniversalLanguageUnderstandingProvider;

  beforeEach(() => {
    nluProvider = new UniversalLanguageUnderstandingProvider();
    engine = new OrderCheckoutEngine(
      async () => mockCatalog,
      async () => ({ id: 'cfg-del', tenantId: 'tnt-test', storeId: 'str-test', isEnabled: true, deliveryFee: 500, createdAt: new Date(), updatedAt: new Date() }),
      async () => [
        { id: 'pay-cod', displayName: 'كاش عند الاستلام', methodType: 'cash_on_delivery', isActive: true, tenantId: 'tnt-test', storeId: 'str-test', displayOrder: 1, createdAt: new Date(), updatedAt: new Date() },
        { id: 'pay-jawali', displayName: 'جوالي / محفظة جوالي', methodType: 'wallet', isActive: true, tenantId: 'tnt-test', storeId: 'str-test', displayOrder: 2, createdAt: new Date(), updatedAt: new Date() }
      ],
      undefined,
      undefined,
      nluProvider
    );
  });

  it('1. Category Availability Query: "هل يوجد لديكم عصير" returns category status without adding to cart', async () => {
    const session = createTestSession('conv-cat-1');
    const response = await engine.handleCheckoutMessage('هل يوجد لديكم عصير', session, context);

    expect(response).toBeDefined();
    expect(response).toMatch(/عصير|دلسي|متوفر/);
    expect(session.checkoutState?.cart.length).toBe(0);
  });

  it('2. Multi-product request with size/color attributes: "اشتي عسل افريقيا وسط و1 بسكوت ابو ولد وحبه دلسي احمر كبير"', async () => {
    const session = createTestSession('conv-multi-1');
    const msg = 'اشتي عسل افريقيا وسط و1 بسكوت ابو ولد وحبه دلسي احمر كبير';
    const response = await engine.handleCheckoutMessage(msg, session, context);

    const cart = session.checkoutState?.cart || [];
    expect(response).toBeDefined();
    expect(cart.length).toBe(3);

    const names = cart.map(i => i.productName);
    expect(names.some(n => n.includes('عسل أفريقيا (وسط)'))).toBe(true);
    expect(names.some(n => n.includes('بسكوت ابو ولد'))).toBe(true);
    expect(names.some(n => n.includes('دلسي كبير احمر'))).toBe(true);
  });

  it('3. Ambiguity & Subsequent Clarification: "اشتي بسكوت ابو ولد وعسل افريقيا ولسي كبير احمر" -> "وسط"', async () => {
    const session = createTestSession('conv-amb-1');

    // Turn 1: Multi-item where honey is ambiguous
    const msg1 = 'اشتي بسكوت ابو ولد وعسل افريقيا ولسي كبير احمر';
    const res1 = await engine.handleCheckoutMessage(msg1, session, context);

    const cartTurn1 = session.checkoutState?.cart || [];
    expect(res1).toBeDefined();
    expect(res1).toMatch(/عسل/);

    expect(cartTurn1.length).toBe(2); // biscuit and dalsey added
    expect(session.checkoutState?.pendingClarification).toBeDefined();
    expect(session.checkoutState?.pendingClarification?.type).toBe('PRODUCT_AMBIGUITY');

    // Turn 2: User responds with "وسط"
    const res2 = await engine.handleCheckoutMessage('وسط', session, context);
    expect(res2).toBeDefined();

    const cartTurn2 = session.checkoutState?.cart || [];
    expect(cartTurn2.length).toBe(3); // honey added
    expect(cartTurn2.some(i => i.productName.includes('عسل أفريقيا (وسط)'))).toBe(true);
    expect(session.checkoutState?.pendingClarification).toBeUndefined();
    expect(session.checkoutState?.deliveryAddress).not.toBe('وسط');
  });

  it('4. Customer Identity Gate: Enforces valid customer name and phone before order creation', async () => {
    const session = createTestSession('conv-gate-1');

    // Add items and address/payment
    await engine.handleCheckoutMessage('اشتي بسكوت ابو ولد', session, context);
    await engine.handleCheckoutMessage('عنواني شارع النصر جوار المحول والدفع كاش', session, context);

    // Provide phone number only
    await engine.handleCheckoutMessage('774780112', session, context);
    expect(session.checkoutState?.customerPhone).toBe('774780112');

    // Attempt to confirm order without providing customer name
    const resConfirm = await engine.handleCheckoutMessage('نعم أؤكد الطلب', session, context);
    expect(resConfirm).toMatch(/الاسم الكريم|تزويدنا بالاسم/);
    expect(session.checkoutState?.step).not.toBe('ORDER_CREATED');
  });
});
