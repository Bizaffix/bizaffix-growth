import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '../generated/prisma/client';
import type { Channel, SequenceStatus } from '../generated/prisma/client';
import { AuthUser } from '../auth/decorators';
import { OutreachEngine } from './engine.service';
import { normalizeEmail, toE164 } from './outreach.utils';
import { forecastSend, outreachConfig } from './outreach.config';
import { EnrollInput, SequenceInput } from './outreach.schemas';
import { z } from 'zod';
import { ContactPrefsSchema, ListEnrollmentsSchema, ListMessagesSchema } from './outreach.schemas';

const stepsInclude = {
  steps: { orderBy: { position: 'asc' }, include: { variants: { orderBy: { label: 'asc' } } } },
} satisfies Prisma.SequenceInclude;

@Injectable()
export class SequencesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: OutreachEngine,
  ) {}

  /* ---------------- Sequences ---------------- */

  async list(orgId: string) {
    const sequences = await this.prisma.sequence.findMany({
      where: { organizationId: orgId, status: { not: 'ARCHIVED' } },
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { steps: true } }, createdBy: { select: { name: true } } },
    });
    const counts = await this.prisma.enrollment.groupBy({
      by: ['sequenceId', 'status'],
      where: { organizationId: orgId, sequenceId: { in: sequences.map((s) => s.id) } },
      _count: { _all: true },
    });
    const sent = await this.prisma.outreachMessage.findMany({
      where: { organizationId: orgId, direction: 'OUTBOUND', sentAt: { not: null }, enrollment: { is: { sequenceId: { in: sequences.map((s) => s.id) } } } },
      select: { repliedAt: true, replyClass: true, enrollment: { select: { sequenceId: true } } },
    });
    return sequences.map((s) => {
      const byStatus = Object.fromEntries(counts.filter((c) => c.sequenceId === s.id).map((c) => [c.status, c._count._all]));
      const mine = sent.filter((m) => m.enrollment?.sequenceId === s.id);
      return {
        ...s,
        enrollments: byStatus,
        sent: mine.length,
        replied: mine.filter((m) => m.repliedAt).length,
        interested: mine.filter((m) => m.replyClass === 'INTERESTED' || m.replyClass === 'QUESTION').length,
      };
    });
  }

  async get(orgId: string, id: string) {
    const s = await this.prisma.sequence.findFirst({ where: { id, organizationId: orgId }, include: stepsInclude });
    if (!s) throw new NotFoundException('Sequence not found');
    return { ...s, stats: await this.stats(orgId, s) };
  }

  /** Per-step, per-variant numbers for A/B testing. */
  private async stats(orgId: string, s: Prisma.SequenceGetPayload<{ include: typeof stepsInclude }>) {
    const rows = await this.prisma.outreachMessage.findMany({
      where: { organizationId: orgId, direction: 'OUTBOUND', stepId: { in: s.steps.map((x) => x.id) }, sentAt: { not: null } },
      select: { variantId: true, openedAt: true, repliedAt: true, replyClass: true },
    });
    const enrollments = await this.prisma.enrollment.groupBy({ by: ['status'], where: { sequenceId: s.id }, _count: { _all: true } });
    const pending = await this.prisma.outreachMessage.count({ where: { stepId: { in: s.steps.map((x) => x.id) }, status: 'PENDING_APPROVAL' } });
    const variants: Record<string, { sent: number; opened: number; replied: number; interested: number; bounced: number }> = {};
    for (const step of s.steps) {
      for (const v of step.variants) {
        const mine = rows.filter((r) => r.variantId === v.id);
        variants[v.id] = {
          sent: mine.length,
          opened: mine.filter((r) => r.openedAt).length,
          replied: mine.filter((r) => r.repliedAt).length,
          interested: mine.filter((r) => r.replyClass === 'INTERESTED' || r.replyClass === 'QUESTION').length,
          bounced: mine.filter((r) => r.replyClass === 'BOUNCE').length,
        };
      }
    }
    return {
      enrollments: Object.fromEntries(enrollments.map((e) => [e.status, e._count._all])),
      pendingApproval: pending,
      variants,
    };
  }

  async create(user: AuthUser, input: SequenceInput) {
    const s = await this.prisma.sequence.create({
      data: {
        organizationId: user.organizationId,
        name: input.name,
        description: input.description,
        stopOnReply: input.stopOnReply,
        createdById: user.userId,
        steps: {
          create: input.steps.map((step, position) => ({
            position,
            channel: step.channel,
            delayDays: position === 0 ? 0 : step.delayDays,
            variants: { create: step.variants.map((v) => variantData(v)) },
          })),
        },
      },
    });
    return this.get(user.organizationId, s.id);
  }

  /**
   * Replaces the sequence definition. Steps and variants keep their ids (and stats) when the
   * client sends the id back; ones left out are deleted.
   */
  async update(user: AuthUser, id: string, input: SequenceInput) {
    const existing = await this.prisma.sequence.findFirst({ where: { id, organizationId: user.organizationId }, include: stepsInclude });
    if (!existing) throw new NotFoundException('Sequence not found');

    await this.prisma.$transaction(async (tx) => {
      await tx.sequence.update({ where: { id }, data: { name: input.name, description: input.description, stopOnReply: input.stopOnReply } });
      const keepSteps = new Set(input.steps.map((s) => s.id).filter(Boolean));
      await tx.sequenceStep.deleteMany({ where: { sequenceId: id, id: { notIn: [...keepSteps] as string[] } } });

      for (const [position, step] of input.steps.entries()) {
        const data = { position, channel: step.channel, delayDays: position === 0 ? 0 : step.delayDays };
        const own = step.id && existing.steps.find((s) => s.id === step.id);
        const stepId = own ? (await tx.sequenceStep.update({ where: { id: own.id }, data })).id : (await tx.sequenceStep.create({ data: { ...data, sequenceId: id } })).id;

        const keepVariants = step.variants.map((v) => v.id).filter(Boolean) as string[];
        await tx.sequenceVariant.deleteMany({ where: { stepId, id: { notIn: keepVariants } } });
        for (const v of step.variants) {
          const ownVariant = v.id && own && own.variants.find((x) => x.id === v.id);
          if (ownVariant) await tx.sequenceVariant.update({ where: { id: ownVariant.id }, data: variantData(v) });
          else await tx.sequenceVariant.create({ data: { ...variantData(v), stepId } });
        }
      }
    });
    return this.get(user.organizationId, id);
  }

  async setStatus(user: AuthUser, id: string, status: SequenceStatus) {
    const s = await this.prisma.sequence.findFirst({ where: { id, organizationId: user.organizationId }, include: stepsInclude });
    if (!s) throw new NotFoundException('Sequence not found');
    if (status === 'ACTIVE') {
      if (!s.steps.length) throw new BadRequestException('Add at least one step first');
      const empty = s.steps.find((st) => !st.variants.length);
      if (empty) throw new BadRequestException(`Step ${empty.position + 1} has no message`);
    }
    if (status === 'ARCHIVED') {
      const running = await this.prisma.enrollment.findMany({ where: { sequenceId: id, status: { in: ['ACTIVE', 'PAUSED'] } }, select: { id: true } });
      await this.engine.setStatus(running.map((r) => r.id), 'STOPPED', 'Sequence archived');
    }
    return this.prisma.sequence.update({ where: { id }, data: { status } });
  }

  /* ---------------- Enrollment ---------------- */

  async enroll(user: AuthUser, sequenceId: string, input: EnrollInput) {
    const orgId = user.organizationId;
    const seq = await this.prisma.sequence.findFirst({ where: { id: sequenceId, organizationId: orgId }, include: stepsInclude });
    if (!seq) throw new NotFoundException('Sequence not found');
    if (seq.status === 'ARCHIVED') throw new BadRequestException('This sequence is archived');
    const firstChannel: Channel = seq.steps[0]?.channel ?? 'EMAIL';

    const leads = await this.prisma.lead.findMany({
      where: {
        organizationId: orgId,
        ...(input.leadIds?.length
          ? { id: { in: input.leadIds } }
          : {
              stage: input.filter?.stage ?? { notIn: ['WON', 'LOST'] },
              ...(input.filter?.minScore != null ? { score: { gte: input.filter.minScore } } : {}),
            }),
      },
      include: { company: { include: { contacts: { orderBy: { createdAt: 'asc' } } } } },
      take: 500,
    });

    const enrolled: { leadId: string; company: string; to: string }[] = [];
    const skipped: { leadId: string; company: string; reason: string }[] = [];

    for (const lead of leads) {
      const company = lead.company;
      const skip = (reason: string) => skipped.push({ leadId: lead.id, company: company.name, reason });

      let contact = input.contactId && leads.length === 1 ? company.contacts.find((c) => c.id === input.contactId) : undefined;
      if (input.contactId && leads.length === 1 && !contact) {
        skip('Contact not found for this company');
        continue;
      }
      if (!contact) {
        for (const c of company.contacts) {
          if (c.doNotContact) continue;
          const addr = firstChannel === 'EMAIL' ? (c.email ? normalizeEmail(c.email) : null) : c.whatsappOptIn ? toE164(c.phone) : null;
          if (addr && !(await this.engine.isSuppressed(orgId, firstChannel, addr))) {
            contact = c;
            break;
          }
        }
      }
      // No usable contact yet: use a public business email the Research Agent found on their website.
      if (!contact && firstChannel === 'EMAIL') {
        const research = (company.researchData ?? null) as { emails?: string[] } | null;
        const known = new Set(company.contacts.map((c) => c.email && normalizeEmail(c.email)));
        for (const raw of research?.emails ?? []) {
          const email = normalizeEmail(raw);
          if (known.has(email) || (await this.engine.isSuppressed(orgId, 'EMAIL', email))) continue;
          contact = await this.prisma.contact.create({
            data: { organizationId: orgId, companyId: company.id, name: `${company.name} team`, email, consentSource: 'Public business email on the company website' },
          });
          break;
        }
      }
      if (!contact) {
        skip(firstChannel === 'EMAIL' ? 'No email address (add a contact or run Research)' : 'No contact with WhatsApp opt-in and a phone number with country code');
        continue;
      }
      if (contact.doNotContact) {
        skip('Contact is marked do-not-contact');
        continue;
      }

      const busy = await this.prisma.enrollment.findFirst({
        where: { contactId: contact.id, OR: [{ sequenceId }, { status: { in: ['ACTIVE', 'PAUSED'] } }] },
        include: { sequence: { select: { name: true } } },
      });
      if (busy) {
        skip(busy.sequenceId === sequenceId ? 'Already enrolled in this sequence' : `Already in sequence "${busy.sequence.name}"`);
        continue;
      }

      await this.prisma.enrollment.create({
        data: { organizationId: orgId, sequenceId, leadId: lead.id, contactId: contact.id, enrolledById: user.userId, nextRunAt: new Date() },
      });
      await this.prisma.activity.create({
        data: {
          organizationId: orgId,
          leadId: lead.id,
          type: 'OUTREACH_ENROLLED',
          content: `Added to sequence "${seq.name}" (${contact.name}${contact.email ? `, ${contact.email}` : ''}).`,
          actorId: user.userId,
        },
      });
      enrolled.push({ leadId: lead.id, company: company.name, to: contact.email ?? contact.phone ?? contact.name });
    }

    return {
      enrolled,
      skipped,
      note: seq.status === 'ACTIVE' ? undefined : 'The sequence is not active yet: activate it to start writing the first messages.',
    };
  }

  listEnrollments(orgId: string, q: z.infer<typeof ListEnrollmentsSchema>) {
    return this.prisma.enrollment.findMany({
      where: { organizationId: orgId, ...(q.sequenceId && { sequenceId: q.sequenceId }), ...(q.leadId && { leadId: q.leadId }), ...(q.status && { status: q.status }) },
      orderBy: { createdAt: 'desc' },
      take: 300,
      include: {
        sequence: { select: { id: true, name: true, _count: { select: { steps: true } } } },
        lead: { select: { id: true, stage: true, company: { select: { name: true } } } },
        contact: { select: { id: true, name: true, email: true, phone: true } },
      },
    });
  }

  async enrollmentAction(user: AuthUser, id: string, action: 'pause' | 'resume' | 'stop') {
    const e = await this.prisma.enrollment.findFirst({ where: { id, organizationId: user.organizationId } });
    if (!e) throw new NotFoundException('Enrollment not found');
    if (action === 'pause') {
      if (e.status !== 'ACTIVE') throw new BadRequestException('Only active enrollments can be paused');
      return this.prisma.enrollment.update({ where: { id }, data: { status: 'PAUSED' } });
    }
    if (action === 'resume') {
      if (e.status !== 'PAUSED') throw new BadRequestException('Only paused enrollments can be resumed');
      const waiting = await this.prisma.outreachMessage.count({ where: { enrollmentId: id, status: { in: ['PENDING_APPROVAL', 'QUEUED', 'SENDING'] } } });
      return this.prisma.enrollment.update({ where: { id }, data: { status: 'ACTIVE', nextRunAt: waiting ? e.nextRunAt : (e.nextRunAt ?? new Date()) } });
    }
    await this.engine.setStatus([id], 'STOPPED', 'Stopped by a team member');
    return this.prisma.enrollment.findUnique({ where: { id } });
  }

  /* ---------------- Messages ---------------- */

  async listMessages(orgId: string, q: z.infer<typeof ListMessagesSchema>) {
    const items = await this.findMessages(orgId, q);
    // Reply drafts: include the lead's message they answer, so it can be read next to the draft.
    const ids = items.map((m) => m.replyToId).filter((x): x is string => !!x);
    const originals = ids.length
      ? await this.prisma.outreachMessage.findMany({ where: { id: { in: ids } }, select: { id: true, subject: true, body: true, address: true, classification: true, sentAt: true } })
      : [];
    // Scheduled messages: say when each one is expected to go out, or why it is on hold.
    const cfg = outreachConfig();
    const now = new Date();
    return items.map((m) => ({ ...m, ...forecastSend(cfg, m, now), replyTo: originals.find((o) => o.id === m.replyToId) ?? null }));
  }

  private findMessages(orgId: string, q: z.infer<typeof ListMessagesSchema>) {
    return this.prisma.outreachMessage.findMany({
      where: {
        organizationId: orgId,
        ...(q.status && { status: q.status }),
        ...(q.direction && { direction: q.direction }),
        ...(q.leadId && { leadId: q.leadId }),
        ...(q.sequenceId && { enrollment: { is: { sequenceId: q.sequenceId } } }),
      },
      orderBy: q.status === 'PENDING_APPROVAL' || q.status === 'QUEUED' ? { createdAt: 'asc' } : { createdAt: 'desc' },
      take: q.take,
      include: {
        lead: { select: { id: true, stage: true, score: true, company: { select: { name: true, domain: true } } } },
        contact: { select: { id: true, name: true, title: true } },
        step: { select: { position: true } },
        variant: { select: { label: true } },
        enrollment: { select: { id: true, status: true, sequence: { select: { id: true, name: true, status: true } } } },
      },
    });
  }

  /* ---------------- Contacts ---------------- */

  async updateContact(user: AuthUser, id: string, input: z.infer<typeof ContactPrefsSchema>) {
    const c = await this.prisma.contact.findFirst({ where: { id, organizationId: user.organizationId } });
    if (!c) throw new NotFoundException('Contact not found');
    const data: Prisma.ContactUpdateInput = {};
    if (input.phone !== undefined) data.phone = input.phone;
    if (input.email !== undefined) data.email = input.email ? normalizeEmail(input.email) : null;
    if (input.whatsappOptIn !== undefined) {
      data.whatsappOptIn = input.whatsappOptIn;
      data.whatsappOptInAt = input.whatsappOptIn ? new Date() : null;
      if (input.whatsappOptIn) data.consentSource = `WhatsApp opt-in recorded on ${new Date().toISOString().slice(0, 10)}`;
    }
    if (input.doNotContact !== undefined) data.doNotContact = input.doNotContact;
    const updated = await this.prisma.contact.update({ where: { id }, data });
    if (input.doNotContact) {
      const running = await this.prisma.enrollment.findMany({ where: { contactId: id, status: { in: ['ACTIVE', 'PAUSED'] } }, select: { id: true } });
      await this.engine.setStatus(running.map((r) => r.id), 'STOPPED', 'Contact marked do-not-contact');
    }
    return updated;
  }
}

function variantData(v: SequenceInput['steps'][number]['variants'][number]) {
  return {
    label: v.label,
    subject: v.subject,
    body: v.body,
    aiInstructions: v.aiInstructions,
    waTemplateName: v.waTemplateName,
    waLanguage: v.waLanguage,
    waParams: v.waParams ?? Prisma.DbNull,
    weight: v.weight,
  };
}
