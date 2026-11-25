import { Body, Controller, ForbiddenException, Get, Header, HttpCode, Logger, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../auth/decorators';
import { outreachConfig } from './outreach.config';
import { OutreachEngine } from './engine.service';
import { WhatsAppClient } from './whatsapp.client';
import { readToken, toE164 } from './outreach.utils';

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f8fafc;color:#0f172a;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:16px}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:28px;max-width:420px;width:100%;text-align:center}button{background:#4f46e5;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-size:15px;cursor:pointer}p{color:#475569}</style></head>
<body><div class="card">${body}</div></body></html>`;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Routes reached from outside the app: email unsubscribe links, the open pixel and the WhatsApp webhook. */
@Public()
@Controller('outreach')
export class OutreachPublicController {
  private readonly logger = new Logger(OutreachPublicController.name);

  constructor(
    private readonly engine: OutreachEngine,
    private readonly whatsapp: WhatsAppClient,
  ) {}

  /** Shows a confirm button (link scanners prefetch GET links, so GET never unsubscribes by itself). */
  @Get('u/:token')
  @Header('content-type', 'text/html; charset=utf-8')
  @Header('cache-control', 'no-store')
  unsubscribePage(@Param('token') token: string) {
    if (!readToken('unsub', token)) return page('Invalid link', '<h2>This link is not valid</h2><p>It may have been copied incompletely.</p>');
    return page(
      'Unsubscribe',
      `<h2>Unsubscribe</h2><p>Stop receiving emails from ${esc(outreachConfig().fromName)}?</p><form method="post"><button type="submit">Unsubscribe</button></form>`,
    );
  }

  /** Form button and RFC 8058 one-click (List-Unsubscribe-Post) both land here. */
  @Post('u/:token')
  @HttpCode(200)
  @Header('content-type', 'text/html; charset=utf-8')
  async unsubscribe(@Param('token') token: string) {
    const id = readToken('unsub', token);
    if (!id) return page('Invalid link', '<h2>This link is not valid</h2>');
    const r = await this.engine.unsubscribeByMessage(id);
    return page('Unsubscribed', `<h2>You're unsubscribed</h2><p>${r ? esc(r.address) : 'This address'} will not receive further emails from us.</p>`);
  }

  @Get('o/:token')
  @Header('content-type', 'image/gif')
  @Header('cache-control', 'no-store, no-cache, must-revalidate, private')
  async open(@Param('token') token: string, @Res() res: Response) {
    const id = readToken('open', token);
    if (id) await this.engine.trackOpen(id).catch(() => undefined);
    res.end(PIXEL);
  }

  /** Meta webhook verification handshake. */
  @Get('whatsapp/webhook')
  verify(@Query('hub.mode') mode: string, @Query('hub.verify_token') verifyToken: string, @Query('hub.challenge') challenge: string, @Res() res: Response) {
    const expected = outreachConfig().whatsapp?.verifyToken;
    if (mode === 'subscribe' && expected && verifyToken === expected) {
      res.status(200).type('text/plain').send(challenge);
      return;
    }
    res.status(403).send('Forbidden');
  }

  /** Incoming WhatsApp messages and delivery statuses. */
  @Post('whatsapp/webhook')
  @HttpCode(200)
  async webhook(@Req() req: Request & { rawBody?: Buffer }, @Body() body: WhatsAppWebhook) {
    if (!this.whatsapp.verifySignature(req.rawBody, req.header('x-hub-signature-256'))) {
      throw new ForbiddenException('Invalid signature');
    }
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const v = change.value ?? {};
        for (const s of v.statuses ?? []) {
          await this.engine.whatsappStatus(s.id, s.status, s.errors?.[0]?.title ?? s.errors?.[0]?.message).catch((e) => this.logger.warn(e.message));
        }
        for (const m of v.messages ?? []) {
          const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? `[${m.type} message]`;
          await this.engine
            .handleInbound({
              channel: 'WHATSAPP',
              from: toE164(`+${m.from}`) ?? `+${m.from}`,
              subject: '',
              text,
              externalId: m.id,
              inReplyTo: m.context?.id ?? null,
              references: [],
              autoSubmitted: false,
              isDeliveryReport: false,
              bounceIds: [],
              receivedAt: m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date(),
            })
            .catch((e) => this.logger.warn(`WhatsApp inbound failed: ${e.message}`));
        }
      }
    }
    return { ok: true };
  }
}

interface WhatsAppWebhook {
  entry?: {
    changes?: {
      value?: {
        messages?: {
          id: string;
          from: string;
          timestamp?: string;
          type: string;
          text?: { body: string };
          button?: { text: string };
          interactive?: { button_reply?: { title: string }; list_reply?: { title: string } };
          context?: { id?: string };
        }[];
        statuses?: { id: string; status: string; errors?: { title?: string; message?: string }[] }[];
      };
    }[];
  }[];
}
