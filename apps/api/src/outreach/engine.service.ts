import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { REPLY_CLASS_LABELS, type ReplyClass } from '@bizaffix/shared';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '../generated/prisma/client';
import type { Channel, EnrollmentStatus } from '../generated/prisma/client';
import { AuthUser } from '../auth/decorators';
import { EARLY_STAGES, OUTREACH_QUEUE, OutreachJob, PRE_INTEREST_STAGES } from './outreach.constants';
import { inSendingWindow, outreachConfig } from './outreach.config';
import { makeToken, normalizeEmail, pickVariant, textToHtml, toE164 } from './outreach.utils';
import { MailerService, SmtpError } from './mailer.service';
import { WhatsAppClient, WhatsAppError } from './whatsapp.client';
import { WriterContext, WriterService } from './writer.service';
import { ClassifierService } from './classifier.service';
import { NotificationsService } from '../notifications/notifications.service';
import { bookingConfig } from '../booking/booking.utils';
import { WebhooksService } from '../webhooks/webhooks.service';

const DAY = 86_400_000;

const enrollmentInclude = {
  sequence: {
    include: {
      steps: { orderBy: { position: 'asc' }, include: { variants: { orderBy: { label: 'asc' } } } },
    },
  },
  contact: true,
  lead: {
    include: {
      company: {
        include: {
          audits: {
            where: { status: 'COMPLETED' },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { overallScore: true, aiSummary: true, findings: true },
          },
        },
      },
    },
  },
} satisfies Prisma.EnrollmentInclude;
type LoadedEnrollment = Prisma.EnrollmentGetPayload<{ include: typeof enrollmentInclude }>;
type LoadedStep = LoadedEnrollment['sequence']['steps'][number];
type LoadedVariant = LoadedStep['variants'][number];

export interface InboundMessage {
  channel: Channel;
  from: string;
  subject: string;
  text: string;
  externalId: string | null;
  inReplyTo: string | null;
  references: string[];
  autoSubmitted: boolean;
  isDeliveryReport: boolean;
  /** Message-IDs found inside a bounce report (to find the original message). */
  bounceIds: string[];
  receivedAt: Date;
}

/**
 * The outreach engine: prepares each sequence step (AI or template), holds first messages for
 * approval, sends inside sending hours and daily limits, and reacts to replies, bounces and
 * unsubscribes (stop-on-reply, pipeline moves, suppression list).
 */
@Injectable()
export class OutreachEngine {
  private readonly logger = new Logger(OutreachEngine.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: MailerService,
    private readonly whatsapp: WhatsAppClient,
    private readonly writer: WriterService,
    private readonly classifier: ClassifierService,
    private readonly notifications: NotificationsService,
    private readonly webhooks: WebhooksService,
    @InjectQueue(OUTREACH_QUEUE) private readonly queue: Queue<OutreachJob>,
  ) {}

  /* =========================== Scheduler =========================== */

  async tick() {
    const prepared = await this.dispatchDue();
    const sent = await this.sendQueued();
    await this.notifyNewApprovals();
    return { prepared, ...sent };
  }

  /** Drafts waiting for approval since the last check, as one grouped notification per organization. */
  private approvalsCheckedAt = new Date();
  private async notifyNewApprovals() {
    const since = this.approvalsCheckedAt;
    this.approvalsCheckedAt = new Date();
    const groups = await this.prisma.outreachMessage.groupBy({
      by: ['organizationId'],
      where: { status: 'PENDING_APPROVAL', createdAt: { gt: since } },
      _count: { _all: true },
    });
    for (const g of groups) {
      const total = await this.prisma.outreachMessage.count({ where: { organizationId: g.organizationId, status: 'PENDING_APPROVAL' } });
      const n = g._count._all;
      await this.notifications.notify({
        organizationId: g.organizationId,
        type: 'approval',
        title: n === 1 ? 'A new email is ready for approval' : `${n} new emails are ready for approval`,
        body: `${total} waiting in total. Check and approve them so they go out in the next sending window.`,
        url: '/outreach?tab=approvals',
      });
    }
  }

  /** Claims enrollments whose next step is due and queues a "prepare" job for each. */
  async dispatchDue(): Promise<number> {
    const due = await this.prisma.enrollment.findMany({
      where: { status: 'ACTIVE', nextRunAt: { lte: new Date() }, sequence: { status: 'ACTIVE' } },
      select: { id: true, nextRunAt: true },
      orderBy: { nextRunAt: 'asc' },
      take: 50,
    });
    let n = 0;
    for (const e of due) {
      // Claim: only one worker can null nextRunAt for this exact due time.
      const { count } = await this.prisma.enrollment.updateMany({
        where: { id: e.id, status: 'ACTIVE', nextRunAt: e.nextRunAt },
        data: { nextRunAt: null },
      });
      if (!count) continue;
      await this.queue.add('prepare', { kind: 'prepare', enrollmentId: e.id }, { removeOnComplete: 1000, removeOnFail: 1000 });
      n++;
    }
    return n;
  }

  /** Writes the message for the enrollment's current step. Failures retry in 30 minutes. */
  async prepare(enrollmentId: string): Promise<void> {
    try {
      await this.prepareInner(enrollmentId);
    } catch (e) {
      this.logger.error(`Preparing enrollment ${enrollmentId} failed: ${(e as Error).message}`);
      await this.prisma.enrollment.updateMany({
        where: { id: enrollmentId, status: 'ACTIVE', nextRunAt: null },
        data: { nextRunAt: new Date(Date.now() + 30 * 60_000) },
      });
    }
  }

  private async prepareInner(enrollmentId: string) {
    const e = await this.prisma.enrollment.findUnique({ where: { id: enrollmentId }, include: enrollmentInclude });
    if (!e || e.status !== 'ACTIVE') return;
    const steps = e.sequence.steps;
    const step = steps[e.currentStep];
    if (!step) {
      await this.setStatus([e.id], 'COMPLETED', 'All steps sent');
      return;
    }

    if (e.contact.doNotContact) {
      await this.setStatus([e.id], 'STOPPED', 'Contact is marked do-not-contact');
      return;
    }

    const address = this.addressFor(step.channel, e.contact);
    if (!address.ok) {
      await this.skipStep(e, step, address.reason);
      return;
    }
    if (await this.isSuppressed(e.organizationId, step.channel, address.value)) {
      if (step.channel === 'EMAIL') await this.setStatus([e.id], 'UNSUBSCRIBED', 'Address is on the suppression list');
      else await this.skipStep(e, step, 'Phone number is on the suppression list');
      return;
    }

    const variant = await this.chooseVariant(step);
    if (!variant) {
      await this.skipStep(e, step, 'Step has no message variant');
      return;
    }
    if (step.channel === 'WHATSAPP' && !variant.waTemplateName && !variant.body?.trim()) {
      await this.skipStep(e, step, 'WhatsApp step has no template name or text');
      return;
    }

    const previous = await this.previousOutbound(e.id);
    const composed = await this.writer.compose(this.writerContext(e, step, variant, previous));
    const needsApproval = e.currentStep === 0;

    try {
      await this.prisma.outreachMessage.create({
        data: {
          organizationId: e.organizationId,
          enrollmentId: e.id,
          leadId: e.leadId,
          contactId: e.contactId,
          stepId: step.id,
          variantId: variant.id,
          channel: step.channel,
          direction: 'OUTBOUND',
          status: needsApproval ? 'PENDING_APPROVAL' : 'QUEUED',
          address: address.value,
          subject: composed.subject,
          body: composed.body,
          generatedBy: composed.generatedBy,
          inReplyTo: step.channel === 'EMAIL' ? (previous.at(-1)?.externalId ?? null) : null,
          scheduledAt: new Date(),
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // Already prepared earlier. If that message went out, move on; otherwise it is still waiting.
        const existing = await this.prisma.outreachMessage.findFirst({ where: { enrollmentId: e.id, stepId: step.id }, select: { status: true, sentAt: true } });
        if (existing?.status === 'SENT') await this.advance(e.id, existing.sentAt ?? new Date());
        return;
      }
      throw err;
    }

    if (needsApproval) {
      await this.activity(e.organizationId, e.leadId, 'OUTREACH_DRAFT', `First ${step.channel === 'EMAIL' ? 'email' : 'WhatsApp message'} for "${e.sequence.name}" is ready for approval (to ${address.value}).`, 'AGENT', 'outreach-writer');
    }
  }

  /** Sends queued messages that are due, inside sending hours and under the daily limits. */
  async sendQueued(): Promise<{ sent: number; skipped?: string }> {
    const cfg = outreachConfig();
    // Approved answers to a lead's reply go out right away (it's a conversation), whatever the sending hours.
    let sent = 0;
    const replies = await this.prisma.outreachMessage.findMany({
      where: { kind: 'reply', direction: 'OUTBOUND', status: 'QUEUED', scheduledAt: { lte: new Date() } },
      orderBy: { scheduledAt: 'asc' },
      take: 10,
      select: { id: true, channel: true },
    });
    for (const r of replies) {
      if ((r.channel === 'EMAIL' && !cfg.smtp) || (r.channel === 'WHATSAPP' && !cfg.whatsapp)) continue;
      if (await this.sendOne(r.id)) sent++;
    }
    if (!inSendingWindow(cfg)) return { sent, skipped: 'outside sending hours' };
    const channels: { channel: Channel; limit: number; enabled: boolean }[] = [
      { channel: 'EMAIL', limit: cfg.dailyLimit, enabled: cfg.smtp !== null },
      { channel: 'WHATSAPP', limit: cfg.whatsappDailyLimit, enabled: cfg.whatsapp !== null },
    ];
    for (const c of channels) {
      if (!c.enabled) continue;
      const last24h = await this.prisma.outreachMessage.count({
        where: { channel: c.channel, direction: 'OUTBOUND', status: 'SENT', sentAt: { gte: new Date(Date.now() - DAY) } },
      });
      const room = Math.min(c.limit - last24h, cfg.perTick);
      if (room <= 0) continue;
      const batch = await this.prisma.outreachMessage.findMany({
        where: {
          channel: c.channel,
          kind: 'sequence',
          direction: 'OUTBOUND',
          status: 'QUEUED',
          scheduledAt: { lte: new Date() },
          enrollment: { is: { status: 'ACTIVE', sequence: { status: 'ACTIVE' } } },
        },
        orderBy: { scheduledAt: 'asc' },
        take: room,
        select: { id: true },
      });
      for (const m of batch) if (await this.sendOne(m.id)) sent++;
    }
    return { sent };
  }

  /** Sends one queued message. Returns true when it was sent. */
  async sendOne(messageId: string): Promise<boolean> {
    const { count } = await this.prisma.outreachMessage.updateMany({ where: { id: messageId, status: 'QUEUED' }, data: { status: 'SENDING' } });
    if (!count) return false;
    const m = await this.prisma.outreachMessage.findUniqueOrThrow({ where: { id: messageId }, include: { contact: true, variant: true } });

    if (m.contact?.doNotContact || (await this.isSuppressed(m.organizationId, m.channel, m.address))) {
      await this.prisma.outreachMessage.update({ where: { id: m.id }, data: { status: 'REJECTED', error: 'Recipient opted out' } });
      if (m.enrollmentId) await this.setStatus([m.enrollmentId], 'UNSUBSCRIBED', 'Recipient opted out');
      return false;
    }

    const cfg = outreachConfig();
    let externalId: string;
    try {
      if (m.channel === 'EMAIL' && m.kind === 'reply') {
        // A personal answer in an ongoing conversation: no unsubscribe footer or tracking pixel.
        externalId = this.mailer.newMessageId();
        await this.mailer.send({
          to: m.address,
          subject: m.subject || '(no subject)',
          text: m.body,
          html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">${textToHtml(m.body)}</div>`,
          messageId: externalId,
          inReplyTo: m.inReplyTo,
          references: m.inReplyTo ? [m.inReplyTo] : [],
        });
      } else if (m.channel === 'EMAIL') {
        const thread = m.enrollmentId ? await this.previousOutbound(m.enrollmentId) : [];
        const references = thread.map((t) => t.externalId).filter((x): x is string => !!x);
        const unsubscribeUrl = `${cfg.publicApiUrl}/outreach/u/${makeToken('unsub', m.id)}`;
        const footerText = `\n\n--\n${cfg.physicalAddress ? `${cfg.physicalAddress}\n` : ''}Prefer not to hear from us? Unsubscribe: ${unsubscribeUrl}`;
        const pixel = cfg.trackOpens
          ? `<img src="${cfg.publicApiUrl}/outreach/o/${makeToken('open', m.id)}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">`
          : '';
        const html =
          `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">${textToHtml(m.body)}` +
          `<p style="margin-top:28px;font-size:11px;color:#999">${cfg.physicalAddress ? `${textToHtml(cfg.physicalAddress).replace(/<\/?p[^>]*>/g, '')}<br>` : ''}` +
          `<a href="${unsubscribeUrl}" style="color:#999">Unsubscribe</a></p>${pixel}</div>`;
        externalId = this.mailer.newMessageId();
        await this.mailer.send({
          to: m.address,
          subject: m.subject || '(no subject)',
          text: m.body + footerText,
          html,
          messageId: externalId,
          inReplyTo: m.inReplyTo,
          references,
          unsubscribeUrl,
        });
      } else {
        const v = m.variant;
        const params = v?.waTemplateName && m.enrollmentId ? await this.whatsappParams(m.enrollmentId, v) : [];
        const res = v?.waTemplateName
          ? await this.whatsapp.send({ kind: 'template', to: m.address, templateName: v.waTemplateName, language: v.waLanguage || 'en', params })
          : await this.whatsapp.send({ kind: 'text', to: m.address, text: m.body });
        externalId = res.id;
      }
    } catch (err) {
      await this.handleSendError(m, err as Error);
      return false;
    }

    const now = new Date();
    await this.prisma.outreachMessage.update({ where: { id: m.id }, data: { status: 'SENT', sentAt: now, externalId, error: null } });
    if (m.leadId) {
      await this.webhooks.emitLead(m.organizationId, 'email.sent', m.leadId, {
        message: { id: m.id, kind: m.kind, channel: m.channel, to: m.address, subject: m.subject, body: m.body.slice(0, 2000) },
      });
    }
    if (m.kind === 'reply') {
      if (m.leadId) await this.activity(m.organizationId, m.leadId, 'REPLY_SENT', `Reply sent to ${m.address}${m.subject ? `: "${m.subject}"` : ''} (with booking link)`, 'SYSTEM', 'outreach');
      return true;
    }
    if (m.enrollmentId) await this.advance(m.enrollmentId, now);
    if (m.leadId) {
      await this.moveLeadStage(m.organizationId, m.leadId, EARLY_STAGES, 'OUTREACH', 'First outreach message sent');
      await this.activity(
        m.organizationId,
        m.leadId,
        m.channel === 'EMAIL' ? 'EMAIL_SENT' : 'WHATSAPP_SENT',
        m.channel === 'EMAIL' ? `Email sent to ${m.address}: "${m.subject}"` : `WhatsApp message sent to ${m.address}`,
        'SYSTEM',
        'outreach',
      );
    }
    return true;
  }

  private async handleSendError(m: { id: string; enrollmentId: string | null; organizationId: string; channel: Channel; address: string; createdAt: Date; leadId: string | null }, err: Error) {
    const permanent = (err instanceof SmtpError || err instanceof WhatsAppError) && err.permanent;
    const tooOld = Date.now() - m.createdAt.getTime() > 2 * DAY;
    this.logger.warn(`Sending ${m.id} failed (${permanent ? 'permanent' : 'temporary'}): ${err.message}`);
    if (!permanent && !tooOld) {
      await this.prisma.outreachMessage.update({
        where: { id: m.id },
        data: { status: 'QUEUED', scheduledAt: new Date(Date.now() + 30 * 60_000), error: err.message.slice(0, 500) },
      });
      return;
    }
    await this.prisma.outreachMessage.update({ where: { id: m.id }, data: { status: 'FAILED', error: err.message.slice(0, 500) } });
    const recipientRejected = err instanceof SmtpError && [550, 551, 553].includes(err.responseCode ?? 0);
    if (recipientRejected) {
      await this.suppress(m.organizationId, 'EMAIL', m.address, 'Hard bounce at send time');
      if (m.enrollmentId) await this.setStatus([m.enrollmentId], 'BOUNCED', err.message.slice(0, 200));
    } else if (m.enrollmentId) {
      await this.setStatus([m.enrollmentId], 'STOPPED', `Sending failed: ${err.message.slice(0, 200)}`);
    }
    if (m.leadId) await this.activity(m.organizationId, m.leadId, 'OUTREACH_FAILED', `Could not send to ${m.address}: ${err.message.slice(0, 300)}`, 'SYSTEM', 'outreach');
    await this.notifications.notify({
      organizationId: m.organizationId,
      leadId: m.leadId,
      type: 'problem',
      title: recipientRejected ? `Email bounced: ${m.address}` : 'An outreach email could not be sent',
      body: `${m.address}: ${err.message.slice(0, 200)}`,
      url: m.leadId ? `/leads/${m.leadId}` : '/outreach?tab=sent',
    });
  }

  /* =========================== Approval queue =========================== */

  private async ownMessage(user: AuthUser, id: string) {
    const m = await this.prisma.outreachMessage.findFirst({ where: { id, organizationId: user.organizationId } });
    if (!m) throw new NotFoundException('Message not found');
    return m;
  }

  async edit(user: AuthUser, id: string, patch: { subject?: string; body?: string }) {
    const m = await this.ownMessage(user, id);
    if (!['PENDING_APPROVAL', 'QUEUED'].includes(m.status)) throw new BadRequestException('Only messages that are not sent yet can be edited');
    // Only while it is still waiting: the sender may have picked it up since it was read.
    const { count } = await this.prisma.outreachMessage.updateMany({
      where: { id, status: { in: ['PENDING_APPROVAL', 'QUEUED'] } },
      data: { subject: patch.subject ?? m.subject, body: patch.body ?? m.body, generatedBy: 'manual' },
    });
    if (!count) throw new BadRequestException('This message is already being sent, so it can no longer be edited');
    if (m.status === 'QUEUED' && m.leadId) {
      await this.activity(m.organizationId, m.leadId, 'OUTREACH_EDITED', `Scheduled message to ${m.address} edited before sending.`, 'USER', user.userId);
    }
    return this.prisma.outreachMessage.findUniqueOrThrow({ where: { id } });
  }

  async approve(user: AuthUser, id: string, patch: { subject?: string; body?: string }) {
    const m = await this.ownMessage(user, id);
    if (m.status !== 'PENDING_APPROVAL') throw new BadRequestException('This message is not waiting for approval');
    const edited = (patch.subject != null && patch.subject !== m.subject) || (patch.body != null && patch.body !== m.body);
    const updated = await this.prisma.outreachMessage.update({
      where: { id },
      data: {
        status: 'QUEUED',
        approvedById: user.userId,
        approvedAt: new Date(),
        scheduledAt: new Date(),
        subject: patch.subject ?? m.subject,
        body: patch.body ?? m.body,
        ...(edited ? { generatedBy: 'manual' } : {}),
      },
    });
    if (m.leadId) {
      const text = m.kind === 'reply'
        ? `Reply to ${m.address} approved${edited ? ' (edited)' : ''}; sending now.`
        : `First message to ${m.address} approved${edited ? ' (edited)' : ''}; it will send in the next sending window.`;
      await this.activity(m.organizationId, m.leadId, 'OUTREACH_APPROVED', text, 'USER', user.userId);
    }
    return updated;
  }

  async reject(user: AuthUser, id: string) {
    const m = await this.ownMessage(user, id);
    if (!['PENDING_APPROVAL', 'QUEUED'].includes(m.status)) throw new BadRequestException('Only messages that are not sent yet can be rejected');
    await this.prisma.outreachMessage.update({ where: { id }, data: { status: 'REJECTED', error: 'Rejected by a team member' } });
    if (m.enrollmentId) await this.setStatus([m.enrollmentId], 'STOPPED', 'Message rejected by a team member');
    if (m.leadId) await this.activity(m.organizationId, m.leadId, 'OUTREACH_REJECTED', `Outreach message to ${m.address} rejected; sequence stopped for this lead.`, 'USER', user.userId);
    return { rejected: true };
  }

  /** Re-writes a message that is not sent yet (e.g. after research or an audit finished). */
  async regenerate(user: AuthUser, id: string) {
    const m = await this.ownMessage(user, id);
    if (!['PENDING_APPROVAL', 'QUEUED'].includes(m.status)) throw new BadRequestException('Only messages that are not sent yet can be rewritten');
    if (m.kind === 'reply' && m.replyToId) {
      const { composed } = await this.composeReplyFor(m.replyToId);
      return this.prisma.outreachMessage.update({ where: { id }, data: { subject: composed.subject, body: composed.body, generatedBy: composed.generatedBy } });
    }
    if (!m.enrollmentId || !m.stepId) throw new BadRequestException('This message is not part of a sequence');
    const e = await this.prisma.enrollment.findUniqueOrThrow({ where: { id: m.enrollmentId }, include: enrollmentInclude });
    const step = e.sequence.steps.find((s) => s.id === m.stepId);
    const variant = step?.variants.find((v) => v.id === m.variantId) ?? step?.variants[0];
    if (!step || !variant) throw new BadRequestException('The sequence step no longer exists');
    const composed = await this.writer.compose(this.writerContext(e, step, variant, await this.previousOutbound(e.id)));
    return this.prisma.outreachMessage.update({ where: { id }, data: { subject: composed.subject, body: composed.body, generatedBy: composed.generatedBy } });
  }

  /* =========================== Replies =========================== */

  /** Matches an inbound email/WhatsApp message to our outreach, classifies it and applies the effects. */
  async handleInbound(msg: InboundMessage): Promise<'duplicate' | 'unmatched' | ReplyClass> {
    if (msg.externalId && (await this.prisma.outreachMessage.count({ where: { externalId: msg.externalId } }))) return 'duplicate';

    const ids = [msg.inReplyTo, ...msg.references, ...msg.bounceIds].filter((x): x is string => !!x);
    let out = ids.length
      ? await this.prisma.outreachMessage.findFirst({
          where: { externalId: { in: ids }, direction: 'OUTBOUND' },
          orderBy: { sentAt: 'desc' },
        })
      : null;
    if (!out && !msg.isDeliveryReport) {
      const address = msg.channel === 'EMAIL' ? normalizeEmail(msg.from) : (toE164(msg.from) ?? msg.from);
      out = await this.prisma.outreachMessage.findFirst({
        where: { channel: msg.channel, direction: 'OUTBOUND', status: 'SENT', address: { equals: address, mode: 'insensitive' }, sentAt: { gte: new Date(Date.now() - 90 * DAY) } },
        orderBy: { sentAt: 'desc' },
      });
    }
    if (!out) return 'unmatched';

    const cls = await this.classifier.classify(out.organizationId, {
      from: msg.from,
      subject: msg.subject,
      text: msg.text,
      autoSubmitted: msg.autoSubmitted,
      isDeliveryReport: msg.isDeliveryReport,
      leadId: out.leadId,
    });

    let inboundId: string;
    try {
      ({ id: inboundId } = await this.prisma.outreachMessage.create({
        data: {
          organizationId: out.organizationId,
          enrollmentId: out.enrollmentId,
          leadId: out.leadId,
          contactId: out.contactId,
          channel: msg.channel,
          direction: 'INBOUND',
          status: 'RECEIVED',
          address: msg.from,
          subject: msg.subject || null,
          body: msg.text.slice(0, 20_000) || '(empty message)',
          externalId: msg.externalId,
          inReplyTo: msg.inReplyTo,
          generatedBy: 'inbound',
          sentAt: msg.receivedAt,
          classification: cls.category,
          classificationReason: cls.reason,
        },
      }));
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return 'duplicate';
      throw err;
    }

    // Attribute the reply to the most recent message we sent in that conversation (A/B stats).
    const lastSent = out.enrollmentId
      ? ((await this.prisma.outreachMessage.findFirst({
          where: { enrollmentId: out.enrollmentId, direction: 'OUTBOUND', status: 'SENT' },
          orderBy: { sentAt: 'desc' },
        })) ?? out)
      : out;
    if (cls.category === 'BOUNCE') {
      await this.prisma.outreachMessage.update({ where: { id: out.id }, data: { status: 'FAILED', error: 'Bounced', replyClass: 'BOUNCE' } });
    } else if (cls.category !== 'OUT_OF_OFFICE' && !lastSent.repliedAt) {
      await this.prisma.outreachMessage.update({ where: { id: lastSent.id }, data: { repliedAt: msg.receivedAt, replyClass: cls.category } });
    }

    await this.applyReplyEffects(out, cls.category, cls.reason, msg, inboundId);
    return cls.category;
  }

  private async applyReplyEffects(
    out: { organizationId: string; enrollmentId: string | null; leadId: string | null; contactId: string | null; channel: Channel; address: string },
    category: ReplyClass,
    reason: string,
    msg: InboundMessage,
    inboundId: string,
  ) {
    const org = out.organizationId;
    const label = REPLY_CLASS_LABELS[category];
    const channelName = msg.channel === 'EMAIL' ? 'Email' : 'WhatsApp';
    const snippet = msg.text.length > 600 ? `${msg.text.slice(0, 600)}…` : msg.text;
    let effect = '';

    if (category === 'BOUNCE') {
      await this.suppress(org, out.channel, out.address, 'Bounced');
      if (out.enrollmentId) await this.setStatus([out.enrollmentId], 'BOUNCED', 'Email bounced');
      effect = 'Address added to the suppression list; sequence stopped.';
    } else if (category === 'OUT_OF_OFFICE') {
      if (out.enrollmentId) {
        const e = await this.prisma.enrollment.findUnique({ where: { id: out.enrollmentId }, select: { status: true, nextRunAt: true } });
        if (e?.status === 'ACTIVE' && e.nextRunAt) {
          await this.prisma.enrollment.update({ where: { id: out.enrollmentId }, data: { nextRunAt: new Date(Math.max(e.nextRunAt.getTime(), Date.now()) + 3 * DAY) } });
          effect = 'Next follow-up pushed back 3 days.';
        }
      }
    } else if (category === 'UNSUBSCRIBE') {
      await this.unsubscribe(org, out.contactId, out.channel, out.address, 'Asked to stop in a reply');
      effect = 'Unsubscribed: added to the suppression list and marked do-not-contact.';
    } else {
      const stopped = out.contactId ? await this.stopForReply(org, out.contactId) : 0;
      if (stopped) effect = 'Sequence stopped because they replied.';
      if ((category === 'INTERESTED' || category === 'QUESTION') && out.leadId) {
        const moved = await this.moveLeadStage(org, out.leadId, PRE_INTEREST_STAGES, 'INTERESTED', `Reply classified as ${label}`);
        if (moved) effect += ' Lead moved to Interested.';
        // Reply Writer Agent: draft our answer with the booking link, waiting for approval.
        const draft = await this.draftReply(inboundId).catch((e) => {
          this.logger.warn(`Reply draft failed: ${(e as Error).message}`);
          return null;
        });
        if (draft) effect += ' A reply with your booking link is drafted in Approvals.';
      }
    }

    if (out.leadId) {
      await this.activity(
        org,
        out.leadId,
        category === 'BOUNCE' ? 'EMAIL_BOUNCED' : 'REPLY',
        `${channelName} ${category === 'BOUNCE' ? 'bounce' : 'reply'} from ${msg.from} · ${label}: ${reason}${effect ? `\n${effect.trim()}` : ''}${category !== 'BOUNCE' && snippet ? `\n\n"${snippet}"` : ''}`,
        'AGENT',
        'reply-classifier',
      );
    }

    if (out.leadId && category !== 'BOUNCE') {
      const reply = { id: inboundId, channel: msg.channel, from: msg.from, subject: msg.subject || null, text: msg.text.slice(0, 3000), classification: category, reason };
      await this.webhooks.emitLead(org, 'reply.received', out.leadId, { reply });
      if (category === 'INTERESTED' || category === 'QUESTION') {
        await this.webhooks.emitLead(org, 'reply.interested', out.leadId, { reply, replyDraftReady: effect.includes('drafted') });
      }
    }

    // Auto-replies aren't worth a ping; everything else is.
    if (category !== 'OUT_OF_OFFICE') {
      const company = out.leadId
        ? ((await this.prisma.lead.findUnique({ where: { id: out.leadId }, select: { company: { select: { name: true } } } }))?.company.name ?? msg.from)
        : msg.from;
      const hot = category === 'INTERESTED' || category === 'QUESTION';
      await this.notifications.notify({
        organizationId: org,
        leadId: out.leadId,
        type: category === 'BOUNCE' ? 'problem' : 'reply',
        title: category === 'BOUNCE' ? `Email bounced: ${company}` : hot ? `🔥 ${company} replied: ${label}` : `${company} replied: ${label}`,
        body:
          category === 'BOUNCE'
            ? `${out.address} could not receive email and was added to the suppression list.`
            : `${snippet.slice(0, 160) || reason}${effect.includes('drafted') ? ' · Reply drafted: review and send.' : ''}`,
        url: effect.includes('drafted') ? '/outreach?tab=approvals' : out.leadId ? `/leads/${out.leadId}` : '/outreach?tab=replies',
      });
    }
  }

  /* =========================== Reply drafts =========================== */

  /** Signed link to this lead's booking page. */
  bookingUrl(leadId: string): string {
    return `${bookingConfig().publicWebUrl}/book/${makeToken('book', leadId)}`;
  }

  private async composeReplyFor(inboundId: string) {
    const inbound = await this.prisma.outreachMessage.findUniqueOrThrow({
      where: { id: inboundId },
      include: { lead: { include: { company: true } }, contact: true },
    });
    if (inbound.direction !== 'INBOUND' || !inbound.lead) throw new BadRequestException('Only replies from a lead can be answered');
    const thread = await this.prisma.outreachMessage.findMany({
      where: { leadId: inbound.leadId, status: { in: ['SENT', 'RECEIVED'] }, createdAt: { lt: inbound.createdAt } },
      orderBy: { createdAt: 'asc' },
      take: 10,
      select: { direction: true, subject: true, body: true },
    });
    const lastSubject = [...thread].reverse().find((t) => t.subject)?.subject ?? null;
    const c = inbound.lead.company;
    const composed = await this.writer.composeReply({
      organizationId: inbound.organizationId,
      leadId: inbound.lead.id,
      company: { name: c.name, website: c.website, domain: c.domain, city: c.city, country: c.country, industry: c.industry, description: c.description, researchData: c.researchData },
      contactName: inbound.contact?.name ?? inbound.address,
      category: inbound.classification ?? 'OTHER',
      replyText: inbound.body,
      replySubject: inbound.subject || lastSubject,
      thread: thread.map((t) => ({ from: t.direction === 'OUTBOUND' ? ('us' as const) : ('them' as const), subject: t.subject, body: t.body })),
      bookingUrl: this.bookingUrl(inbound.lead.id),
      channel: inbound.channel,
    });
    return { inbound, composed };
  }

  /** Drafts our answer to a lead's reply (waits in Approvals). Returns the existing draft if there is one. */
  async draftReply(inboundId: string) {
    const existing = await this.prisma.outreachMessage.findFirst({
      where: { replyToId: inboundId, kind: 'reply', status: { in: ['PENDING_APPROVAL', 'QUEUED', 'SENDING', 'SENT'] } },
    });
    if (existing) return existing;
    const { inbound, composed } = await this.composeReplyFor(inboundId);
    const draft = await this.prisma.outreachMessage.create({
      data: {
        organizationId: inbound.organizationId,
        kind: 'reply',
        replyToId: inbound.id,
        leadId: inbound.leadId,
        contactId: inbound.contactId,
        channel: inbound.channel,
        direction: 'OUTBOUND',
        status: 'PENDING_APPROVAL',
        address: inbound.channel === 'EMAIL' ? normalizeEmail(inbound.address) : inbound.address,
        subject: composed.subject,
        body: composed.body,
        generatedBy: composed.generatedBy,
        inReplyTo: inbound.externalId,
        scheduledAt: new Date(),
      },
    });
    if (inbound.leadId) await this.activity(inbound.organizationId, inbound.leadId, 'REPLY_DRAFTED', `Reply to ${inbound.address} drafted with the booking link; waiting for approval.`, 'AGENT', 'reply-writer');
    return draft;
  }

  /** "Draft reply" button on any reply in the app. */
  async draftReplyFor(user: AuthUser, inboundId: string) {
    const m = await this.ownMessage(user, inboundId);
    if (m.direction !== 'INBOUND') throw new BadRequestException('Choose a reply from a lead');
    return this.draftReply(inboundId);
  }

  /** Stops every running sequence (that has stop-on-reply on) for a contact. */
  private async stopForReply(organizationId: string, contactId: string): Promise<number> {
    const running = await this.prisma.enrollment.findMany({
      where: { organizationId, contactId, status: { in: ['ACTIVE', 'PAUSED'] }, sequence: { stopOnReply: true } },
      select: { id: true },
    });
    await this.setStatus(running.map((r) => r.id), 'REPLIED', 'Lead replied');
    return running.length;
  }

  /** Unsubscribes a contact everywhere: suppression list, do-not-contact flag, running sequences. */
  async unsubscribe(organizationId: string, contactId: string | null, channel: Channel, address: string, reason: string) {
    await this.suppress(organizationId, channel, address, reason);
    if (!contactId) return;
    await this.prisma.contact.updateMany({ where: { id: contactId, organizationId }, data: { doNotContact: true, consentSource: `Opted out: ${reason}` } });
    const running = await this.prisma.enrollment.findMany({
      where: { organizationId, contactId, status: { in: ['ACTIVE', 'PAUSED'] } },
      select: { id: true },
    });
    await this.setStatus(running.map((r) => r.id), 'UNSUBSCRIBED', reason);
  }

  /** Public unsubscribe link (email footer / List-Unsubscribe one-click). */
  async unsubscribeByMessage(messageId: string): Promise<{ address: string } | null> {
    const m = await this.prisma.outreachMessage.findUnique({ where: { id: messageId } });
    if (!m) return null;
    await this.unsubscribe(m.organizationId, m.contactId, m.channel, m.address, 'Unsubscribe link');
    if (m.leadId) await this.activity(m.organizationId, m.leadId, 'UNSUBSCRIBED', `${m.address} unsubscribed using the link in an email.`, 'SYSTEM', 'outreach');
    return { address: m.address };
  }

  async trackOpen(messageId: string) {
    await this.prisma.outreachMessage.updateMany({ where: { id: messageId, openedAt: null }, data: { openedAt: new Date() } });
    await this.prisma.outreachMessage.updateMany({ where: { id: messageId }, data: { openCount: { increment: 1 } } });
  }

  /** WhatsApp delivery statuses: "read" counts as opened; "failed" marks the message failed. */
  async whatsappStatus(wamid: string, status: string, error?: string) {
    if (status === 'read' || status === 'delivered') {
      if (status === 'read') await this.trackOpenByExternal(wamid);
      return;
    }
    if (status === 'failed') {
      const m = await this.prisma.outreachMessage.findUnique({ where: { externalId: wamid } });
      if (!m) return;
      await this.prisma.outreachMessage.update({ where: { id: m.id }, data: { status: 'FAILED', error: error ?? 'WhatsApp delivery failed' } });
      if (m.leadId) await this.activity(m.organizationId, m.leadId, 'OUTREACH_FAILED', `WhatsApp message to ${m.address} failed: ${error ?? 'unknown reason'}`, 'SYSTEM', 'outreach');
    }
  }

  private async trackOpenByExternal(externalId: string) {
    const m = await this.prisma.outreachMessage.findUnique({ where: { externalId }, select: { id: true } });
    if (m) await this.trackOpen(m.id);
  }

  /* =========================== Helpers =========================== */

  private addressFor(channel: Channel, contact: { email: string | null; phone: string | null; whatsappOptIn: boolean }): { ok: true; value: string } | { ok: false; reason: string } {
    if (channel === 'EMAIL') {
      return contact.email ? { ok: true, value: normalizeEmail(contact.email) } : { ok: false, reason: 'Contact has no email address' };
    }
    if (!this.whatsapp.enabled) return { ok: false, reason: 'WhatsApp is not configured' };
    if (!contact.whatsappOptIn) return { ok: false, reason: 'Contact has not opted in to WhatsApp' };
    const phone = toE164(contact.phone);
    return phone ? { ok: true, value: phone } : { ok: false, reason: 'Contact phone is missing or has no country code (e.g. +44...)' };
  }

  private async chooseVariant(step: LoadedStep): Promise<LoadedVariant | null> {
    if (step.variants.length <= 1) return step.variants[0] ?? null;
    const counts = await this.prisma.outreachMessage.groupBy({
      by: ['variantId'],
      where: { variantId: { in: step.variants.map((v) => v.id) }, direction: 'OUTBOUND', status: { notIn: ['REJECTED'] } },
      _count: { _all: true },
    });
    const map = Object.fromEntries(counts.map((c) => [c.variantId ?? '', c._count._all]));
    return pickVariant(step.variants, map);
  }

  private previousOutbound(enrollmentId: string) {
    return this.prisma.outreachMessage.findMany({
      where: { enrollmentId, direction: 'OUTBOUND', status: 'SENT' },
      orderBy: { sentAt: 'asc' },
      select: { subject: true, body: true, externalId: true, channel: true },
    });
  }

  private writerContext(e: LoadedEnrollment, step: LoadedStep, variant: LoadedVariant, previous: { subject: string | null; body: string; channel: Channel }[]): WriterContext {
    const c = e.lead.company;
    return {
      organizationId: e.organizationId,
      leadId: e.leadId,
      company: {
        name: c.name,
        website: c.website,
        sourceRef: c.sourceRef,
        domain: c.domain,
        city: c.city,
        country: c.country,
        industry: c.industry,
        description: c.description,
        researchData: c.researchData,
      },
      contact: { name: e.contact.name, title: e.contact.title },
      audit: c.audits[0] ?? null,
      stepIndex: step.position,
      channel: step.channel,
      variant,
      previous: previous.filter((p) => p.channel === 'EMAIL'),
    };
  }

  private async whatsappParams(enrollmentId: string, variant: LoadedVariant): Promise<string[]> {
    const e = await this.prisma.enrollment.findUniqueOrThrow({ where: { id: enrollmentId }, include: enrollmentInclude });
    const step = e.sequence.steps.find((s) => s.id === variant.stepId) ?? e.sequence.steps[0];
    const composed = await this.writer.compose(this.writerContext(e, step, variant, []));
    return composed.waParams ?? [];
  }

  /** Moves the enrollment to the next step after a send (or COMPLETED after the last one). */
  private async advance(enrollmentId: string, from: Date) {
    const e = await this.prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      include: { sequence: { include: { steps: { orderBy: { position: 'asc' }, select: { delayDays: true } } } } },
    });
    if (!e || e.status !== 'ACTIVE') return;
    const next = e.currentStep + 1;
    if (next >= e.sequence.steps.length) {
      await this.prisma.enrollment.updateMany({ where: { id: e.id, status: 'ACTIVE' }, data: { currentStep: next, status: 'COMPLETED', nextRunAt: null, stoppedReason: 'All steps sent' } });
      return;
    }
    await this.prisma.enrollment.updateMany({
      where: { id: e.id, status: 'ACTIVE' },
      data: { currentStep: next, nextRunAt: new Date(from.getTime() + e.sequence.steps[next].delayDays * DAY) },
    });
  }

  private async skipStep(e: LoadedEnrollment, step: LoadedStep, reason: string) {
    await this.activity(e.organizationId, e.leadId, 'OUTREACH_SKIPPED', `Step ${step.position + 1} of "${e.sequence.name}" (${step.channel.toLowerCase()}) skipped: ${reason}.`, 'SYSTEM', 'outreach');
    // The skipped step's slot has passed; the next step waits its own delay from now.
    await this.advance(e.id, new Date());
  }

  /** Sets enrollment status and cancels anything still waiting to be sent for them. */
  async setStatus(enrollmentIds: string[], status: EnrollmentStatus, reason: string) {
    if (!enrollmentIds.length) return;
    await this.prisma.enrollment.updateMany({ where: { id: { in: enrollmentIds } }, data: { status, stoppedReason: reason, nextRunAt: null } });
    if (status !== 'ACTIVE' && status !== 'PAUSED') {
      await this.prisma.outreachMessage.updateMany({
        where: { enrollmentId: { in: enrollmentIds }, status: { in: ['PENDING_APPROVAL', 'QUEUED'] } },
        data: { status: 'REJECTED', error: `Cancelled: ${reason}` },
      });
    }
  }

  async isSuppressed(organizationId: string, channel: Channel, address: string) {
    const a = channel === 'EMAIL' ? normalizeEmail(address) : address;
    return (await this.prisma.suppression.count({ where: { organizationId, channel, address: a } })) > 0;
  }

  async suppress(organizationId: string, channel: Channel, address: string, reason: string) {
    const a = channel === 'EMAIL' ? normalizeEmail(address) : address;
    await this.prisma.suppression.upsert({
      where: { organizationId_channel_address: { organizationId, channel, address: a } },
      create: { organizationId, channel, address: a, reason },
      update: {},
    });
  }

  private async moveLeadStage(organizationId: string, leadId: string, from: readonly string[], to: 'OUTREACH' | 'INTERESTED', why: string): Promise<boolean> {
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, organizationId }, select: { stage: true } });
    if (!lead || !from.includes(lead.stage)) return false;
    await this.prisma.lead.update({ where: { id: leadId }, data: { stage: to } });
    await this.activity(organizationId, leadId, 'STAGE_CHANGE', `Stage changed from ${lead.stage} to ${to} (${why})`, 'AGENT', 'outreach', { from: lead.stage, to });
    await this.webhooks.emitLead(organizationId, 'lead.stage_changed', leadId, { from: lead.stage, to, by: 'outreach', reason: why });
    return true;
  }

  private activity(organizationId: string, leadId: string, type: string, content: string, actorType: 'USER' | 'AGENT' | 'SYSTEM', actorId: string, meta?: object) {
    return this.prisma.activity.create({ data: { organizationId, leadId, type, content, actorType, actorId, meta } });
  }
}
