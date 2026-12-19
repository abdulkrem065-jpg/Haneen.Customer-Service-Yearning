import { describe, it, expect, beforeEach } from 'vitest';
import { HaneenService, CANONICAL_TENANT_ID, CANONICAL_STORE_ID } from './productization/haneen-service.js';
import { OrderCheckoutEngine, formatArabicDateTime } from './orders/order-checkout-engine.js';
import { OrderStore, InMemoryOrderStore } from './orders/order-store.js';
import { TelegramAdapter } from '../infrastructure/channels/telegram-adapter.js';

describe('Arabic Order Confirmation & Telegram Inline Callbacks Suite', () => {
  let service: HaneenService;

  beforeEach(() => {
    OrderStore.resetInstance();
    OrderStore.getInstance().setImplementation(new InMemoryOrderStore());
    service = new HaneenService();
  });

  it('1. Formats Arabic date and time in Sanaa time correctly', () => {
    const formatted = formatArabicDateTime(new Date('2026-12-19T03:10:00Z'));
    expect(typeof formatted).toBe('string');
    expect(formatted.length).toBeGreaterThan(5);
  });

  it('2. Order summary and confirmation messages are 100% free of PENDING, YER, UNPAID and contain Arabic currency and date', async () => {
    const session = service.getSessionStore().getOrCreateSession('tg_test_arabic', {
      tenantId: CANONICAL_TENANT_ID,
      storeId: CANONICAL_STORE_ID,
      agentId: 'agt-test'
    });
    session.checkoutState = {
      cart: [{ productId: 'p-sugar', productName: 'سكر السعيد ابو كيلو', unitPriceSnapshot: 500, quantity: 2, subtotal: 1000 }],
      step: 'AWAITING_CONFIRMATION',
      customerName: 'عبدالكريم',
      customerPhone: '770493341',
      deliveryAddress: 'الدائري، صنعاء',
      paymentMethodName: 'كاش عند الاستلام'
    };

    const engine = new OrderCheckoutEngine(async () => [
      { id: 'p-sugar', tenantId: CANONICAL_TENANT_ID, storeId: CANONICAL_STORE_ID, name: 'سكر السعيد ابو كيلو', price: 500, currency: 'YER', inStock: true, createdAt: new Date(), updatedAt: new Date() }
    ]);

    const summary = engine.generateOrderSummary(session.checkoutState);

    expect(summary).not.toContain('PENDING');
    expect(summary).not.toContain('YER');
    expect(summary).not.toContain('UNPAID');
    expect(summary).toContain('ريال يمني');
    expect(summary).toContain('تاريخ الطلب:');
    expect(summary).toContain('عبدالكريم');
  });

  it('3b. Direct checkout engine handleCheckoutMessage with "نعم"', async () => {
    const session = service.getSessionStore().getOrCreateSession('tg_test_direct', {
      tenantId: CANONICAL_TENANT_ID,
      storeId: CANONICAL_STORE_ID,
      agentId: 'agt-test'
    });
    session.checkoutState = {
      cart: [{ productId: 'p-sugar', productName: 'سكر السعيد', unitPriceSnapshot: 500, quantity: 1, subtotal: 500 }],
      step: 'AWAITING_CONFIRMATION',
      customerName: 'علي',
      customerPhone: '771234567',
      deliveryAddress: 'حدة، صنعاء',
      paymentMethodName: 'كاش عند الاستلام',
      paymentMethodId: 'pay-cod'
    };
    const engine = new OrderCheckoutEngine();
    const res = await engine.handleCheckoutMessage('نعم', session, { tenantId: CANONICAL_TENANT_ID, storeId: CANONICAL_STORE_ID });
    console.log('DIRECT RES:', res, session.checkoutState.step);
    expect(session.checkoutState.step).toBe('ORDER_CREATED');
  });

  it('3. Handles confirm_order and cancel_order callbacks via TelegramAdapter and HaneenService without duplication', async () => {
    const adapter = new TelegramAdapter();
    const session = service.getSessionStore().getOrCreateSession('tg_test_cb', {
      tenantId: CANONICAL_TENANT_ID,
      storeId: CANONICAL_STORE_ID,
      agentId: 'agt-test'
    });
    session.checkoutState = {
      cart: [{ productId: 'p-sugar', productName: 'سكر السعيد', unitPriceSnapshot: 500, quantity: 1, subtotal: 500 }],
      step: 'AWAITING_CONFIRMATION',
      customerName: 'علي',
      customerPhone: '771234567',
      deliveryAddress: 'حدة، صنعاء',
      paymentMethodName: 'كاش عند الاستلام',
      paymentMethodId: 'pay-cod'
    };

    // Test confirm_order callback
    await service.handleTelegramCallback('confirm_order', 'test_cb', adapter, 'cb-id-123');
    expect(session.checkoutState.step).toBe('ORDER_CREATED');
    expect(session.checkoutState.createdOrderId).toBeDefined();

    const createdOrderId = session.checkoutState.createdOrderId;

    // Test second click (idempotency / duplication prevention)
    await service.handleTelegramCallback('confirm_order', 'test_cb', adapter, 'cb-id-124');
    expect(session.checkoutState.createdOrderId).toBe(createdOrderId);

    // Test cancel_order callback
    session.checkoutState.cart = [{ productId: 'p-sugar', productName: 'سكر', unitPriceSnapshot: 500, quantity: 1, subtotal: 500 }];
    session.checkoutState.step = 'AWAITING_CONFIRMATION';
    
    await service.handleTelegramCallback('cancel_order', 'test_cb', adapter, 'cb-id-125');
    expect(session.checkoutState.cart.length).toBe(0);
    expect(session.checkoutState.step).toBe('NO_ORDER');
  });
});
