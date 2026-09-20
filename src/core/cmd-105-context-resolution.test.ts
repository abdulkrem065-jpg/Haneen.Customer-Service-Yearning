import { describe, it, expect, beforeEach } from 'vitest';
import { OrderCheckoutEngine } from './orders/order-checkout-engine';
import { UniversalLanguageUnderstandingProvider } from './nlu/language-understanding';
import { BusinessResolver } from './orders/business-resolver';
import { ConversationSession } from './productization/session-store';
import { DataOperationContext } from './data/provider';
import { Product } from './data/domain';

const context: DataOperationContext = {
  tenantId: 'tnt-test',
  storeId: 'str-test'
};

const mockCatalog: Product[] = [
  { id: 'p-sugar', name: 'سكر السعيد ابو كيلو', price: 500, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'p-honey-md', name: 'عسل أفريقيا (وسط)', price: 3000, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'p-honey-sm', name: 'عسل أفريقيا (صغير)', price: 1500, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'p-biscuit', name: 'بسكوت ابو ولد', price: 100, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'p-dalsey-red-lg', name: 'دلسي كبير احمر', price: 400, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() }
];

const mockOrderStore: any = {
  createOrder: async () => ({ id: 'ORD-12345678-0001' }),
  getOrderById: async () => null
};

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

describe('CMD-105 — Context Manager & Semantic Business Resolver Hardening', () => {
  let nluProvider: UniversalLanguageUnderstandingProvider;
  let checkoutEngine: OrderCheckoutEngine;

  beforeEach(() => {
    nluProvider = new UniversalLanguageUnderstandingProvider();
    checkoutEngine = new OrderCheckoutEngine(
      async () => mockCatalog,
      undefined,
      undefined,
      mockOrderStore,
      undefined,
      nluProvider
    );
  });

  it('1. Weak Match Guard: "عسل ابو 600" MUST NOT resolve to "سكر السعيد ابو كيلو"', () => {
    const res = BusinessResolver.resolveSingleProduct(
      { rawText: 'عسل ابو 600', queryPhrase: 'عسل ابو 600', quantity: 1 },
      mockCatalog
    );

    expect(res.product?.id).not.toBe('p-sugar');
    expect(res.status).toBe('AMBIGUOUS');
    expect(res.candidates?.map(c => c.name)).toContain('عسل أفريقيا (وسط)');
  });

  it('2. Category Query Overrides Clarification: "انواع العسل" overcomes pending clarification', async () => {
    const session = createTestSession('conv-cmd105-1');

    // Turn 1: Ambiguous honey purchase prompt creates pendingClarification
    await checkoutEngine.handleCheckoutMessage('اشتي عسل افريقيا', session, context);
    expect(session.checkoutState?.pendingClarification).toBeDefined();

    // Turn 2: User asks "انواع العسل" -> overrides clarification and lists honey types
    const res2 = await checkoutEngine.handleCheckoutMessage('انواع العسل', session, context);
    expect(res2).toContain('عسل أفريقيا');
    expect(session.checkoutState?.pendingClarification).toBeUndefined();
    expect(session.checkoutState?.lastResultSet).toBeDefined();
    expect(session.checkoutState?.lastResultSet?.length).toBeGreaterThan(0);
  });

  it('3. Contextual Price Query: "ماهي الاسعار لكل نوع" returns prices from lastResultSet without cart mutation', async () => {
    const session = createTestSession('conv-cmd105-2');

    // Turn 1: Ask for honey types
    await checkoutEngine.handleCheckoutMessage('انواع العسل', session, context);

    // Turn 2: Ask for prices of each type
    const res2 = await checkoutEngine.handleCheckoutMessage('ماهي الاسعار لكل نوع', session, context);
    expect(res2).toBeTruthy();
    expect(res2).toContain('3000');
    expect(session.checkoutState?.cart.length).toBe(0);
  });

  it('4. Size Attribute Selection: "وسط" selects "عسل أفريقيا (وسط)" and is NOT converted to address', async () => {
    const session = createTestSession('conv-cmd105-3');

    // Turn 1: Multi item prompt
    await checkoutEngine.handleCheckoutMessage('اشتي بسكوت ابو ولد وعسل افريقيا', session, context);

    // Turn 2: User specifies "وسط"
    const res2 = await checkoutEngine.handleCheckoutMessage('وسط', session, context);
    expect(res2).toContain('عسل أفريقيا (وسط)');
    expect(session.checkoutState?.deliveryAddress).toBeUndefined();
    expect(session.checkoutState?.cart.map(c => c.productName)).toContain('عسل أفريقيا (وسط)');
  });

  it('5. Ordinal Selection: "الأول" selects candidate 1 from context', async () => {
    const session = createTestSession('conv-cmd105-4');

    // Turn 1: Category inquiry
    await checkoutEngine.handleCheckoutMessage('انواع العسل', session, context);

    // Turn 2: "أريد الأول"
    const res2 = await checkoutEngine.handleCheckoutMessage('أريد الأول', session, context);
    expect(res2).toContain('تمت إضافة');
    expect(session.checkoutState?.cart.length).toBe(1);
  });

  it('6. Address parsing safety: "وسط" or product keywords are never recorded as address', async () => {
    const session = createTestSession('conv-cmd105-5');

    await checkoutEngine.handleCheckoutMessage('اشتي 1 بسكوت ابو ولد', session, context);
    await checkoutEngine.handleCheckoutMessage('وسط', session, context);

    expect(session.checkoutState?.deliveryAddress).toBeUndefined();

    // Now provide actual address
    await checkoutEngine.handleCheckoutMessage('شارع الزبيري جوار البنك', session, context);
    expect(session.checkoutState?.deliveryAddress).toContain('شارع الزبيري');
  });
});
