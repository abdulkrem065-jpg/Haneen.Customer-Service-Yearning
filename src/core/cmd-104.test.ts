import { describe, it, expect, beforeEach } from 'vitest';
import { OrderCheckoutEngine, ActionGuard } from './orders/order-checkout-engine';
import { UniversalLanguageUnderstandingProvider } from './nlu/language-understanding';
import { BusinessResolver } from './orders/business-resolver';
import { ConversationSession } from './productization/session-store';
import { DataOperationContext } from './data/provider';
import { Product, PaymentMethod } from './data/domain';

const context: DataOperationContext = {
  tenantId: 'tnt-test',
  storeId: 'str-test'
};

const mockCatalog: Product[] = [
  { id: 'prod-sugar', name: 'سكر السعيد ابو كيلو', price: 500, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-samn', name: 'سمن الماس', price: 2500, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-biscuit', name: 'بسكوت ابو ولد', price: 100, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-biskrem', name: 'بسكوت بسكريم كبير', price: 300, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-ananas', name: 'أناناس طازج', price: 500, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-dalsey-red-sm', name: 'دلسي صغير احمر', price: 200, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-dalsey-red-lg', name: 'دلسي كبير احمر', price: 400, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-tuna', name: 'تونة الغواص', price: 700, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-honey-sm', name: 'عسل أفريقيا صغير', price: 1200, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-honey-md', name: 'عسل أفريقيا وسط', price: 2500, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-honey-600', name: 'عسل ابو 600', price: 600, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-rani', name: 'راني علب', price: 250, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() },
  { id: 'prod-indomie-yellow', name: 'اندومي اصفر', price: 150, inStock: true, tenantId: 'tnt-test', storeId: 'str-test', currency: 'YER', createdAt: new Date(), updatedAt: new Date() }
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

describe('CMD-104 — GLOBAL CONVERSATIONAL UNDERSTANDING & CONTEXT RESOLUTION', () => {
  let engine: OrderCheckoutEngine;
  let nluProvider: UniversalLanguageUnderstandingProvider;

  beforeEach(() => {
    nluProvider = new UniversalLanguageUnderstandingProvider();
    engine = new OrderCheckoutEngine(
      async () => mockCatalog,
      async () => ({ id: 'cfg-del', tenantId: 'tnt-test', storeId: 'str-test', isEnabled: true, deliveryFee: 500, createdAt: new Date(), updatedAt: new Date() }),
      async () => [
        { id: 'pay-cod', displayName: 'كاش عند الاستلام', methodType: 'cash_on_delivery', isActive: true, tenantId: 'tnt-test', storeId: 'str-test', displayOrder: 1, createdAt: new Date(), updatedAt: new Date() },
        { id: 'pay-jawali', displayName: 'جوالي / محفظة جوالي', methodType: 'wallet', isActive: true, tenantId: 'tnt-test', storeId: 'str-test', displayOrder: 2, createdAt: new Date(), updatedAt: new Date() },
        { id: 'pay-jeeb', displayName: 'محفظة جيب', methodType: 'wallet', isActive: true, tenantId: 'tnt-test', storeId: 'str-test', displayOrder: 3, createdAt: new Date(), updatedAt: new Date() },
        { id: 'pay-disabled', displayName: 'محفظة كاش', methodType: 'wallet', isActive: false, tenantId: 'tnt-test', storeId: 'str-test', displayOrder: 4, createdAt: new Date(), updatedAt: new Date() }
      ],
      undefined,
      undefined,
      nluProvider
    );
  });

  it('Scenario A: Multi-product order parsing without dropping items', async () => {
    const session = createTestSession('conv-a');
    const msg = 'اريد 1 بسكوت ابو ولد وعسل ابو 600 وراني علب واندومي اصفر';
    const res = await engine.handleCheckoutMessage(msg, session, context);

    expect(res).toBeDefined();
    const cart = session.checkoutState?.cart || [];
    expect(cart.length).toBeGreaterThanOrEqual(3);
    const names = cart.map(i => i.productName);
    expect(names.some(n => n.includes('بسكوت ابو ولد'))).toBe(true);
    expect(names.some(n => n.includes('عسل'))).toBe(true);
    expect(names.some(n => n.includes('راني'))).toBe(true);
    expect(names.some(n => n.includes('اندومي'))).toBe(true);
  });

  it('Scenario B: Sequential user update retains requested additions correctly', async () => {
    const session = createTestSession('conv-b');
    await engine.handleCheckoutMessage('اريد 1 بسكوت ابو ولد وعسل ابو 600', session, context);
    
    const res = await engine.handleCheckoutMessage('اشتي سمن الماس و2 بسكوت ابو ولد وواحد دلسي احمر كبير', session, context);
    expect(res).toBeDefined();

    const cart = session.checkoutState?.cart || [];
    const names = cart.map(i => i.productName);
    expect(names.some(n => n.includes('سمن الماس'))).toBe(true);
    expect(names.some(n => n.includes('بسكوت ابو ولد'))).toBe(true);
    expect(names.some(n => n.includes('دلسي كبير احمر'))).toBe(true);
  });

  it('Scenario C: Reconcile phrase replaces cart completely', async () => {
    const session = createTestSession('conv-c');
    await engine.handleCheckoutMessage('اريد 1 بسكوت ابو ولد وعسل ابو 600', session, context);
    
    const res = await engine.handleCheckoutMessage('ركز على الطلب: 1 سكر و1 تونة', session, context);
    expect(res).toContain('تم تعديل ومزامنة طلبك بنجاح');

    const cart = session.checkoutState?.cart || [];
    expect(cart).toHaveLength(2);
    const names = cart.map(i => i.productName);
    expect(names.some(n => n.includes('سكر'))).toBe(true);
    expect(names.some(n => n.includes('تونة'))).toBe(true);
    expect(names.some(n => n.includes('بسكوت'))).toBe(false);
  });

  it('Scenario D: Single product replace phrase replaces target item while retaining others', async () => {
    const session = createTestSession('conv-d');
    await engine.handleCheckoutMessage('اريد سكر وتونة وبسكوت ابو ولد', session, context);

    const res = await engine.handleCheckoutMessage('لا، بدل بسكوت ابو ولد خليه سمن الماس', session, context);
    expect(res).toBeDefined();

    const cart = session.checkoutState?.cart || [];
    const names = cart.map(i => i.productName);
    expect(names.some(n => n.includes('سمن الماس'))).toBe(true);
    expect(names.some(n => n.includes('بسكوت ابو ولد'))).toBe(false);
    expect(names.some(n => n.includes('سكر'))).toBe(true);
    expect(names.some(n => n.includes('تونة'))).toBe(true);
  });

  it('Scenario E & F: Pending Clarification for ambiguous product and subsequent resolution', async () => {
    const session = createTestSession('conv-ef');
    const res1 = await engine.handleCheckoutMessage('أريد عسل أفريقيا', session, context);

    expect(res1).toContain('تتوفر لدينا عدة أنواع');
    expect(session.checkoutState?.pendingClarification).toBeDefined();
    expect(session.checkoutState?.pendingClarification?.type).toBe('PRODUCT_AMBIGUITY');

    const res2 = await engine.handleCheckoutMessage('وسط', session, context);
    expect(res2).toContain('عسل أفريقيا وسط');
    expect(session.checkoutState?.pendingClarification).toBeUndefined();

    const cart = session.checkoutState?.cart || [];
    expect(cart.some(i => i.productName === 'عسل أفريقيا وسط')).toBe(true);
  });

  it('Scenario G: Address context isolation - "وسط" answering product ambiguity is NOT saved as address', async () => {
    const session = createTestSession('conv-g');
    await engine.handleCheckoutMessage('أريد عسل أفريقيا', session, context);

    await engine.handleCheckoutMessage('وسط', session, context);
    expect(session.checkoutState?.deliveryAddress).not.toBe('وسط');
  });

  it('Scenario H: Address intelligence - accepts explicit address and rejects random text as address', async () => {
    const session = createTestSession('conv-h');
    await engine.handleCheckoutMessage('أريد سكر', session, context);

    const res1 = await engine.handleCheckoutMessage('صنعاء شارع حدة جوار بنك اليمن', session, context);
    expect(session.checkoutState?.deliveryAddress).toContain('شارع حدة');

    const session2 = createTestSession('conv-h2');
    await engine.handleCheckoutMessage('أريد سكر', session2, context);
    await engine.handleCheckoutMessage('اندومي', session2, context);
    expect(session2.checkoutState?.deliveryAddress).toBeUndefined();
  });

  it('Scenario I: Payment method resolution & disabled method safety error', async () => {
    const session = createTestSession('conv-i');
    await engine.handleCheckoutMessage('أريد سكر', session, context);

    await engine.handleCheckoutMessage('محفظة جيب', session, context);
    expect(session.checkoutState?.paymentMethodId).toBe('pay-jeeb');

    const session2 = createTestSession('conv-i2');
    await engine.handleCheckoutMessage('أريد سكر', session2, context);
    const resDisabled = await engine.handleCheckoutMessage('محفظة كاش', session2, context);
    expect(resDisabled).toContain('غير مفعلة حالياً');
  });

  it('Scenario J & K: ActionGuard identity, address & payment gates', async () => {
    const session = createTestSession('conv-jk');
    session.checkoutState = {
      cart: [{ productId: 'prod-sugar', productName: 'سكر السعيد ابو كيلو', quantity: 1, unitPriceSnapshot: 500, subtotal: 500 }],
      step: 'AWAITING_CONFIRMATION'
    };

    const res1 = await engine.handleCheckoutMessage('نعم', session, context);
    expect(res1).toContain('يرجى تزويدنا برقم الهاتف');

    session.checkoutState.customerPhone = '7747480112';
    session.checkoutState.customerName = 'علي الحيمي';

    const res2 = await engine.handleCheckoutMessage('نعم', session, context);
    expect(res2).toContain('عنوان التوصيل');
  });

  it('Scenario M: Informational queries (Price / Availability) do NOT mutate cart', async () => {
    const session = createTestSession('conv-m');
    const resPrice = await engine.handleCheckoutMessage('بكم بسكوت ابو ولد؟', session, context);

    expect(resPrice).toContain('100');
    expect(session.checkoutState?.cart).toHaveLength(0);

    const resAvail = await engine.handleCheckoutMessage('عندكم بسكوت للعيال؟', session, context);
    expect(resAvail).toContain('بسكوت');
    expect(session.checkoutState?.cart).toHaveLength(0);
  });

  it('Scenario N: Semantic query "أبغى الشيء الأرخص اللي ينحط مع الرز" resolves cheapest item (سمن)', async () => {
    const session = createTestSession('conv-n');
    const res = await engine.handleCheckoutMessage('أبغى الشيء الأرخص اللي ينحط مع الرز', session, context);

    expect(res).toBeDefined();
    const cart = session.checkoutState?.cart || [];
    expect(cart.length).toBeGreaterThan(0);
    expect(cart[0].productName).toMatch(/سمن|تونة|تونه/);
  });

  it('Scenario O: Order status query retrieves order info', async () => {
    const session = createTestSession('conv-o');
    const res = await engine.handleCheckoutMessage('أين طلبي ORD-20260825-0001؟', session, context);

    expect(res).toBeDefined();
    expect(res).toContain('ORD-20260825-0001');
  });

  it('Scenario P & Q: Human handoff transitions status and attaches order context', async () => {
    const session = createTestSession('conv-pq');
    await engine.handleCheckoutMessage('أريد 1 سكر', session, context);

    const res = await engine.handleCheckoutMessage('اريد موظف بشري', session, context);
    expect(res).toContain('تم تحويلك إلى الدعم البشري');
    expect(session.status).toBe('REQUIRES_HUMAN');
    expect(session.handoffState).toBeDefined();
    expect(session.handoffState?.orderContext?.items).toHaveLength(1);
  });
});
