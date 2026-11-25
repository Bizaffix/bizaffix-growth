import { Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { outreachConfig } from './outreach.config';

export type WhatsAppOutgoing =
  | { kind: 'template'; to: string; templateName: string; language: string; params: string[] }
  | { kind: 'text'; to: string; text: string };

export class WhatsAppError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean,
  ) {
    super(message);
  }
}

/**
 * WhatsApp Business Cloud API (Meta).
 * Business-initiated messages must use a Meta-approved template; free text is only allowed
 * within 24 hours of the person's last message to you.
 */
@Injectable()
export class WhatsAppClient {
  get enabled() {
    return outreachConfig().whatsapp !== null;
  }

  async send(msg: WhatsAppOutgoing): Promise<{ id: string }> {
    const wa = outreachConfig().whatsapp;
    if (!wa) throw new WhatsAppError('WhatsApp is not configured (WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN)', true);

    const to = msg.to.replace(/^\+/, '');
    const payload =
      msg.kind === 'template'
        ? {
            messaging_product: 'whatsapp',
            to,
            type: 'template',
            template: {
              name: msg.templateName,
              language: { code: msg.language || 'en' },
              components: msg.params.length
                ? [{ type: 'body', parameters: msg.params.map((text) => ({ type: 'text', text: text || '-' })) }]
                : [],
            },
          }
        : { messaging_product: 'whatsapp', to, type: 'text', text: { body: msg.text, preview_url: false } };

    let res: Response;
    try {
      res = await fetch(`https://graph.facebook.com/${wa.apiVersion}/${wa.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { authorization: `Bearer ${wa.accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new WhatsAppError(`WhatsApp request failed: ${(e as Error).message}`, false);
    }
    const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string; code?: number } };
    if (!res.ok || !json.messages?.[0]?.id) {
      const permanent = res.status >= 400 && res.status < 500 && res.status !== 429;
      throw new WhatsAppError(`WhatsApp API ${res.status}: ${json.error?.message ?? 'unknown error'}`, permanent);
    }
    return { id: json.messages[0].id };
  }

  /** Verifies Meta's X-Hub-Signature-256 header against the raw request body. */
  verifySignature(rawBody: Buffer | undefined, header: string | undefined): boolean {
    const secret = outreachConfig().whatsapp?.appSecret;
    if (!secret) return false;
    if (!rawBody || !header?.startsWith('sha256=')) return false;
    const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`);
    const given = Buffer.from(header);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }
}
