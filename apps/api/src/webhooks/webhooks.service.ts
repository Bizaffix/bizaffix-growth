import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { createHmac, randomBytes } from 'node:crypto';
import { WEBHOOK_EVENTS, type WebhookEvent } from '@bizaffix/shared';
import { PrismaService } from '../prisma/prisma.service';
import { decrypt, encrypt } from '../common/crypto';
import { assertPublicUrl, BlockedUrlError } from '../audit/checks/safe-fetch';
import { bookingConfig } from '../booking/booking.utils';

export const WEBHOOKS_QUEUE = 'webhooks';
/** Endpoint is paused after this many deliveries failed in a row (each after all retries). */
const PAUSE_AFTER_FAILURES = 20;
const KEEP_DELIVERIES_DAYS = 30;

/** Signature n8n (or any receiver) can check: HMAC-SHA256 of "<timestamp>.<body>" with the endpoint secret. */
export function signPayload(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

/**
 * Outgoing webhooks: every important event is sent as signed JSON to the organization's endpoints
 * (e.g. an n8n Webhook node), through a queue with retries, and logged.
 */
@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);
  private lastPrune = 0;

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(WEBHOOKS_QUEUE) private readonly queue: Queue<{ deliveryId: string }>,
  ) {}

  /** Fire-and-forget: records one delivery per subscribed endpoint and queues it. Never throws. */
  async emit(organizationId: string, event: WebhookEvent, data: Record<string, unknown>): Promise<void> {
    try {
      const endpoints = await this.prisma.webhookEndpoint.findMany({
        where: { organizationId, enabled: true, OR: [{ events: { has: event } }, { events: { has: '*' } }] },
        select: { id: true },
      });
      for (const ep of endpoints) {
        const delivery = await this.prisma.webhookDelivery.create({ data: { endpointId: ep.id, event, payload: {} } });
        const payload = { id: delivery.id, event, occurredAt: new Date().toISOString(), app: bookingConfig().publicWebUrl, data };
        await this.prisma.webhookDelivery.update({ where: { id: delivery.id }, data: { payload: payload as object } });
        await this.queue.add('deliver', { deliveryId: delivery.id }, { attempts: 6, backoff: { type: 'exponential', delay: 30_000 }, removeOnComplete: 500, removeOnFail: 500 });
      }
      if (Date.now() - this.lastPrune > 3_600_000) {
        this.lastPrune = Date.now();
        await this.prisma.webhookDelivery.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - KEEP_DELIVERIES_DAYS * 86_400_000) } } });
      }
    } catch (e) {
      this.logger.warn(`Webhook emit ${event} failed: ${(e as Error).message}`);
    }
  }

  /** Emits an event about a lead, with a standard lead summary (company, stage, score, contact, link). */
  async emitLead(organizationId: string, event: WebhookEvent, leadId: string, extra: Record<string, unknown> = {}): Promise<void> {
    try {
      const l = await this.prisma.lead.findUnique({
        where: { id: leadId },
        select: {
          id: true,
          stage: true,
          priority: true,
          score: true,
          interestedService: true,
          company: { select: { name: true, website: true, industry: true, city: true, country: true, phone: true, source: true, contacts: { take: 1, orderBy: { createdAt: 'asc' }, select: { name: true, email: true, phone: true } } } },
        },
      });
      if (!l) return;
      const { contacts, ...company } = l.company;
      await this.emit(organizationId, event, {
        lead: { id: l.id, stage: l.stage, priority: l.priority, score: l.score, interestedService: l.interestedService, url: `${bookingConfig().publicWebUrl}/leads/${l.id}`, company, contact: contacts[0] ?? null },
        ...extra,
      });
    } catch (e) {
      this.logger.warn(`Webhook emit ${event} failed: ${(e as Error).message}`);
    }
  }

  /** One HTTP attempt. Throws on failure so the queue retries; marks the delivery FAILED after the last try. */
  async deliver(deliveryId: string, attempt: number, isLastAttempt: boolean) {
    const d = await this.prisma.webhookDelivery.findUnique({ where: { id: deliveryId }, include: { endpoint: true } });
    if (!d || d.status === 'SUCCESS' || !d.endpoint.enabled) return;
    const body = JSON.stringify(d.payload);
    const ts = Math.floor(Date.now() / 1000).toString();
    let code: number | null = null;
    let error: string | null = null;
    try {
      await this.checkUrl(d.endpoint.url);
      const res = await fetch(d.endpoint.url, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Bizaffix-Webhooks/1.0',
          'x-bizaffix-event': d.event,
          'x-bizaffix-delivery': d.id,
          'x-bizaffix-timestamp': ts,
          'x-bizaffix-signature': signPayload(decrypt(d.endpoint.secretEncrypted), ts, body),
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      code = res.status;
      if (res.status < 200 || res.status >= 300) error = `HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`.trim();
    } catch (e) {
      const err = e as Error & { cause?: { code?: string } };
      const code = err.cause?.code;
      error =
        err.name === 'TimeoutError'
          ? 'Timed out after 10s'
          : code === 'ECONNREFUSED'
            ? 'Connection refused (is n8n running and the URL correct?)'
            : code === 'ENOTFOUND'
              ? 'Host not found (check the webhook URL)'
              : code
                ? `${err.message} (${code})`
                : err.message;
    }

    if (!error) {
      await this.prisma.webhookDelivery.update({ where: { id: d.id }, data: { status: 'SUCCESS', attempts: attempt, responseCode: code, error: null, deliveredAt: new Date() } });
      await this.prisma.webhookEndpoint.update({ where: { id: d.endpointId }, data: { failureCount: 0, lastDeliveryAt: new Date() } });
      return;
    }
    await this.prisma.webhookDelivery.update({ where: { id: d.id }, data: { status: isLastAttempt ? 'FAILED' : 'PENDING', attempts: attempt, responseCode: code, error: error.slice(0, 500) } });
    if (isLastAttempt) {
      const ep = await this.prisma.webhookEndpoint.update({ where: { id: d.endpointId }, data: { failureCount: { increment: 1 } } });
      if (ep.failureCount >= PAUSE_AFTER_FAILURES) {
        await this.prisma.webhookEndpoint.update({ where: { id: ep.id }, data: { enabled: false } });
        this.logger.warn(`Webhook ${ep.url} paused after ${ep.failureCount} failed deliveries`);
      }
    }
    throw new Error(error);
  }

  private async checkUrl(url: string) {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) throw new BadRequestException('Webhook URL must start with https:// (or http://)');
    // Self-hosted n8n on the same server/network can be allowed explicitly.
    if (process.env.WEBHOOKS_ALLOW_PRIVATE === 'true') return;
    try {
      await assertPublicUrl(u);
    } catch (e) {
      throw new BadRequestException(e instanceof BlockedUrlError ? `${e.message}. For n8n on the same server, set WEBHOOKS_ALLOW_PRIVATE=true.` : 'The webhook host could not be found');
    }
  }

  /* ---------------- Settings API ---------------- */

  private validEvents(events: string[]) {
    const known = new Set(Object.keys(WEBHOOK_EVENTS));
    const bad = events.filter((e) => e !== '*' && !known.has(e));
    if (bad.length) throw new BadRequestException(`Unknown events: ${bad.join(', ')}`);
    if (!events.length) throw new BadRequestException('Choose at least one event');
  }

  async list(organizationId: string) {
    const eps = await this.prisma.webhookEndpoint.findMany({ where: { organizationId }, orderBy: { createdAt: 'asc' } });
    return Promise.all(
      eps.map(async ({ secretEncrypted: _s, ...ep }) => ({
        ...ep,
        deliveries: await this.prisma.webhookDelivery.findMany({
          where: { endpointId: ep.id },
          orderBy: { createdAt: 'desc' },
          take: 15,
          select: { id: true, event: true, status: true, attempts: true, responseCode: true, error: true, createdAt: true },
        }),
      })),
    );
  }

  async create(organizationId: string, userId: string, input: { url: string; description?: string | null; events: string[] }) {
    await this.checkUrl(input.url);
    this.validEvents(input.events);
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    const ep = await this.prisma.webhookEndpoint.create({
      data: { organizationId, url: input.url, description: input.description || null, events: input.events, secretEncrypted: encrypt(secret), createdById: userId },
    });
    // The signing secret is shown once.
    return { id: ep.id, secret };
  }

  async update(organizationId: string, id: string, input: { url?: string; description?: string | null; events?: string[]; enabled?: boolean }) {
    await this.own(organizationId, id);
    if (input.url) await this.checkUrl(input.url);
    if (input.events) this.validEvents(input.events);
    await this.prisma.webhookEndpoint.update({
      where: { id },
      data: { ...input, ...(input.enabled ? { failureCount: 0 } : {}) },
    });
    return { updated: true };
  }

  async remove(organizationId: string, id: string) {
    await this.own(organizationId, id);
    await this.prisma.webhookEndpoint.delete({ where: { id } });
    return { deleted: true };
  }

  /** Sends a sample event right away (bypassing the event filter) so the receiver can be set up. */
  async test(organizationId: string, id: string) {
    const ep = await this.own(organizationId, id);
    if (!ep.enabled) return { ok: false, error: 'This webhook is paused. Turn it on first.' };
    const delivery = await this.prisma.webhookDelivery.create({ data: { endpointId: ep.id, event: 'test', payload: {} } });
    const payload = {
      id: delivery.id,
      event: 'test',
      occurredAt: new Date().toISOString(),
      app: bookingConfig().publicWebUrl,
      data: { message: 'Bizaffix webhook test', lead: { id: 'lead_example', company: 'Example Clinic', stage: 'INTERESTED', url: `${bookingConfig().publicWebUrl}/leads/lead_example` } },
    };
    await this.prisma.webhookDelivery.update({ where: { id: delivery.id }, data: { payload } });
    try {
      await this.deliver(delivery.id, 1, true);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  async revealSecret(organizationId: string, id: string) {
    const ep = await this.own(organizationId, id);
    return { secret: decrypt(ep.secretEncrypted) };
  }

  private async own(organizationId: string, id: string) {
    const ep = await this.prisma.webhookEndpoint.findFirst({ where: { id, organizationId } });
    if (!ep) throw new NotFoundException('Webhook not found');
    return ep;
  }
}
