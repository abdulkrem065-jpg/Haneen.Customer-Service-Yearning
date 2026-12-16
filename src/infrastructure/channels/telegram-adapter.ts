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
  };
}

export class TelegramAdapter implements IChannelAdapter {
  channelType: ChannelType = 'TELEGRAM';

  capabilities: IChannelCapabilities = {
    supportsText: true,
    supportsImages: true,
    supportsFiles: false,
    supportsButtons: true,
    supportsQuickReplies: false,
    supportsLocation: true,
    supportsTypingIndicator: true
  };

  public sentMessages: OutgoingMessage[] = [];

  async parseExternalPayload(payload: unknown): Promise<ExternalMessageIdentity> {
    if (!payload || typeof payload !== 'object') {
      throw new InvalidPayloadError('Malformed Telegram payload', this.channelType);
    }

    const update = payload as Partial<TelegramUpdate>;
    const msg = update.message;

    if (!msg || (!msg.text && !msg.location)) {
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

    return {
      externalMessageId: String(msg.message_id),
      externalSenderId: String(senderId),
      externalConversationId: String(chatId),
      channel: this.channelType,
      text,
      metadata
    };
  }

  async sendMessage(message: OutgoingMessage): Promise<void> {
    this.sentMessages.push(message);

    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (!botToken) {
      // Non-blocking if token not configured
      return;
    }

    try {
      const chatId = message.conversationId.replace(/^tg_/, '');
      const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
      const payload = {
        chat_id: chatId,
        text: message.text,
        parse_mode: 'HTML'
      };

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

  async sendAdminAlert(alertText: string, adminChatId?: string): Promise<void> {
    const chatId = adminChatId || process.env.TELEGRAM_ADMIN_CHAT_ID;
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
