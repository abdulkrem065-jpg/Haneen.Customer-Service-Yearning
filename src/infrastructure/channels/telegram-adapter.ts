import { IChannelAdapter, ExternalMessageIdentity, IChannelCapabilities } from '../../core/channels/interfaces';
import { OutgoingMessage, ChannelType } from '../../core/types';
import { InvalidPayloadError } from '../../core/channels/errors';

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    from?: {
      id: number;
      first_name?: string;
      username?: string;
    };
    chat: {
      id: number;
      type: string;
      title?: string;
      first_name?: string;
    };
    date: number;
    text?: string;
    location?: {
      latitude: number;
      longitude: number;
    };
    contact?: {
      phone_number: string;
      first_name?: string;
      last_name?: string;
      user_id?: number;
    };
  };
  callback_query?: {
    id: string;
    from: { id: number; first_name?: string; username?: string };
    message?: { chat: { id: number }; message_id: number };
    data?: string;
  };
}

export class TelegramAdapter implements IChannelAdapter {
  channelType: ChannelType = 'TELEGRAM';

  capabilities: IChannelCapabilities = {
    supportsText: true,
    supportsImages: true,
    supportsFiles: false,
    supportsButtons: true,
    supportsQuickReplies: true,
    supportsLocation: true,
    supportsTypingIndicator: true
  };

  public sentMessages: OutgoingMessage[] = [];

  async parseExternalPayload(payload: unknown): Promise<ExternalMessageIdentity> {
    if (!payload || typeof payload !== 'object') {
      throw new InvalidPayloadError('Malformed Telegram payload', this.channelType);
    }

    const update = payload as Partial<TelegramUpdate>;
    if (update.callback_query) {
      const cb = update.callback_query;
      return {
        externalMessageId: cb.id,
        externalSenderId: String(cb.from.id),
        externalConversationId: String(cb.message?.chat.id || cb.from.id),
        channel: this.channelType,
        text: `__CALLBACK__:${cb.data || ''}`,
        metadata: { callbackQuery: cb }
      };
    }

    const msg = update.message;
    if (!msg || (!msg.text && !msg.location && !msg.contact)) {
      throw new InvalidPayloadError('Invalid or empty Telegram message format', this.channelType);
    }

    const chatId = msg.chat?.id || msg.from?.id;
    const senderId = msg.from?.id || chatId;

    if (!chatId) {
      throw new InvalidPayloadError('Missing Telegram chat ID', this.channelType);
    }

    let text = msg.text || '';
    let metadata: Record<string, unknown> = {
      chatType: msg.chat.type,
      fromUser: msg.from
    };

    if (msg.location) {
      const lat = msg.location.latitude;
      const lng = msg.location.longitude;
      const mapsUrl = `https://maps.google.com/?q=${lat},${lng}`;
      text = mapsUrl;
      metadata.location = { latitude: lat, longitude: lng, googleMapsUrl: mapsUrl };
    }

    if (msg.contact) {
      text = `__CONTACT__:${msg.contact.phone_number}`;
      metadata.contact = msg.contact;
    }

    return {
      externalMessageId: String(msg.message_id),
      externalSenderId: String(senderId),
      externalConversationId: String(chatId),
      channel: this.channelType,
      text,
      metadata
    };
  }

  async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (!botToken || !callbackQueryId) return;
    try {
      await fetch(`https://api.telegram.org/bot${botToken}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ callback_query_id: callbackQueryId, text: text || '' })
      });
    } catch (e) {
      console.warn('[TelegramAdapter] Failed to answer callback query:', e);
    }
  }

  async sendMessage(message: OutgoingMessage): Promise<void> {
    this.sentMessages.push(message);

    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (!botToken) {
      return;
    }

    try {
      const chatId = message.conversationId.replace(/^tg_/, '');
      const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
      const isOrderSummary = message.text.includes('ملخص الطلب') || message.text.includes('يرجى تأكيد الطلب') || message.text.includes('هل تؤكد الطلب');

      const payload: any = {
        chat_id: chatId,
        text: message.text,
        parse_mode: 'HTML'
      };

      if (isOrderSummary) {
        payload.reply_markup = {
          inline_keyboard: [
            [
              { text: '✅ تأكيد الطلب', callback_data: 'confirm_order' },
              { text: '❌ إلغاء الطلب', callback_data: 'cancel_order' }
            ]
          ]
        };
      }

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        const errText = await response.text();
        console.error(`[TelegramAdapter] Non-OK response from Telegram API (${response.status}):`, errText);
      }
    } catch (err: any) {
      console.error('[TelegramAdapter] Error sending Telegram message:', err.message || err);
    }
  }

  async sendContactRequest(conversationId: string, textPrompt: string): Promise<void> {
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (!botToken) return;
    try {
      const chatId = conversationId.replace(/^tg_/, '');
      const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
      const payload = {
        chat_id: chatId,
        text: textPrompt,
        reply_markup: {
          keyboard: [
            [{ text: 'مشاركة رقم الهاتف (مطلوب للتحقق)', request_contact: true }]
          ],
          resize_keyboard: true,
          one_time_keyboard: true
        }
      };
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (err) {
      console.error('[TelegramAdapter] Error sending contact request:', err);
    }
  }

  async sendInlineKeyboard(conversationId: string, text: string, buttons: Array<{ text: string; callback_data: string }[]>): Promise<void> {
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (!botToken) return;
    try {
      const chatId = conversationId.replace(/^tg_/, '');
      const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
      const payload = {
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: buttons
        }
      };
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (err) {
      console.error('[TelegramAdapter] Error sending inline keyboard:', err);
    }
  }

  async sendAdminAlert(alertText: string, adminChatId?: string): Promise<void> {
    const chatId = adminChatId || process.env.TELEGRAM_ADMIN_CHAT_ID || '682510937';
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (!chatId || !botToken) return;

    try {
      const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: alertText,
          parse_mode: 'HTML'
        })
      });
    } catch (err) {
      console.warn('[TelegramAdapter] Failed to send admin alert to Telegram:', err);
    }
  }
}
