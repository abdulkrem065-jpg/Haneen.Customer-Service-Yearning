import { describe, it, expect, beforeEach } from 'vitest';
import { TelegramAdapter } from './telegram-adapter';
import { HaneenService } from '../../core/productization/haneen-service';

describe('Telegram Integration & Channel Adapter Tests', () => {
  let adapter: TelegramAdapter;
  let haneenService: HaneenService;

  beforeEach(() => {
    adapter = new TelegramAdapter();
    haneenService = new HaneenService();
  });

  it('1. Parses external text payload successfully', async () => {
    const rawPayload = {
      update_id: 12345,
      message: {
        message_id: 1,
        from: { id: 987654, first_name: 'Ahmed' },
        chat: { id: 987654, type: 'private' },
        date: Date.now(),
        text: 'أهلاً سناء'
      }
    };

    const identity = await adapter.parseExternalPayload(rawPayload);
    expect(identity.externalMessageId).toBe('1');
    expect(identity.externalSenderId).toBe('987654');
    expect(identity.externalConversationId).toBe('987654');
    expect(identity.channel).toBe('TELEGRAM');
    expect(identity.text).toBe('أهلاً سناء');
  });

  it('2. Parses location payload and converts to Google Maps URL without product search', async () => {
    const rawPayload = {
      update_id: 12346,
      message: {
        message_id: 2,
        from: { id: 987654, first_name: 'Ahmed' },
        chat: { id: 987654, type: 'private' },
        date: Date.now(),
        location: { latitude: 15.3522, longitude: 44.2081 }
      }
    };

    const identity = await adapter.parseExternalPayload(rawPayload);
    expect(identity.text).toContain('https://maps.google.com/?q=15.3522,44.2081');
    expect(identity.metadata?.location).toBeDefined();

    // Set up session with cart and process message via HaneenService
    const session = haneenService.getSessionStore().getOrCreateSession('tg_987654', {
      tenantId: 'tnt-41f0d530',
      storeId: 'str-2c6ad81f',
      agentId: 'agt-c93183d5'
    });
    session.checkoutState = {
      cart: [{ productId: 'p1', productName: 'عسل سدر طبيعي', quantity: 1, unitPriceSnapshot: 6000, subtotal: 6000 }],
      step: 'AWAITING_ADDRESS_AND_PAYMENT'
    };

    const response = await haneenService.processMessage({
      message: identity.text,
      conversationId: 'tg_987654'
    });

    expect(response.message).toBeDefined();
    expect(response.message).toContain('عنوان التوصيل');
    const updatedSession = haneenService.getSessionStore().getSession('tg_987654');
    expect(updatedSession?.checkoutState?.deliveryAddress).toContain('https://maps.google.com/?q=15.3522,44.2081');
  });

  it('3. Non-blocking execution when TELEGRAM_BOT_TOKEN is missing', async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    const outMsg = {
      messageId: 'msg-1',
      conversationId: 'tg_987654',
      text: 'اختبار عدم التعطل',
      handoffToHuman: false
    };

    await expect(adapter.sendMessage(outMsg)).resolves.toBeUndefined();
    expect(adapter.sentMessages).toContain(outMsg);
  });
});
