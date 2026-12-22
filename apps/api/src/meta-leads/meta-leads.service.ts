import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../auth/decorators';
import { LeadsService } from '../leads/leads.service';
import { CreateLeadSchema } from '../leads/leads.schemas';
import { IntelService } from '../intel/intel.service';
import { AuditService } from '../audit/audit.service';
import { SequencesService } from '../outreach/sequences.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MetaGraphClient } from './meta-graph.client';
import { metaLeadsConfig } from './meta-leads.config';
import { LeadgenEvent, MappedMetaLead, mapMetaLead } from './meta-leads.utils';

export type MetaLeadOutcome = 'imported' | 'merged' | 'already_processed' | 'ignored' | 'failed';

/** A PENDING row older than this is treated as a crashed attempt and retried. */
const STALE_PENDING_MS = 2 * 60_000;

/**
 * Meta Lead Ads: turns a `leadgen` webhook event (Facebook or Instagram lead form) into a CRM lead,
 * then queues the same research / qualification agents a Lead Generation import does.
 */
@Injectable()
export class MetaLeadsService {
  private readonly logger = new Logger(MetaLeadsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly graph: MetaGraphClient,
    private readonly leads: LeadsService,
    private readonly intel: IntelService,
    private readonly audits: AuditService,
    private readonly sequences: SequencesService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Handles one event. Idempotent on Meta's leadgen_id: a repeated delivery never creates a second lead. */
  async handle(event: LeadgenEvent): Promise<MetaLeadOutcome> {
    const cfg = metaLeadsConfig();
    if (!cfg.ready || event.pageId !== cfg.pageId) {
      this.logger.warn(`Ignored lead ${event.leadgenId}: page ${event.pageId || '(none)'} is not the configured META_PAGE_ID`);
      return 'ignored';
    }
    const org = await this.prisma.organization.findUnique({ where: { id: cfg.organizationId }, select: { id: true } });
    if (!org) {
      this.logger.error('META_ORGANIZATION_ID does not match any organization');
      return 'failed';
    }

    const claim = await this.claim(org.id, event);
    if (!claim) return 'already_processed';

    try {
      const data = await this.graph.getLead(event.leadgenId);
      const mapped = mapMetaLead(data);
      const user = await this.actingUser(org.id);
      const result = await this.createLead(user, mapped);
      await this.prisma.metaLead.update({
        where: { id: claim.id },
        data: { status: result.merged ? 'MERGED' : 'IMPORTED', leadId: result.leadId, platform: mapped.source === 'instagram_lead_ad' ? 'instagram' : 'facebook', error: null },
      });
      await this.afterCreate(user, result.leadId, mapped, result.merged).catch((e) => this.logger.warn(`Follow-up for Meta lead ${event.leadgenId} failed: ${(e as Error).message}`));
      return result.merged ? 'merged' : 'imported';
    } catch (e) {
      const message = (e as Error).message.slice(0, 500);
      this.logger.error(`Meta lead ${event.leadgenId} failed: ${message}`);
      await this.prisma.metaLead.update({ where: { id: claim.id }, data: { status: 'FAILED', error: message } });
      // Tell the team once; Meta redelivers and the retry is silent.
      if (claim.fresh) {
        await this.notifications.notify({
          organizationId: org.id,
          type: 'problem',
          title: 'A Facebook/Instagram lead could not be imported',
          body: `${message.slice(0, 160)} Meta will send it again; check the Meta settings if this keeps happening.`,
          url: '/discovery',
        });
      }
      return 'failed';
    }
  }

  /** Reserves the leadgen_id (unique). Returns null when it was already handled or is being handled right now. */
  private async claim(organizationId: string, event: LeadgenEvent): Promise<{ id: string; fresh: boolean } | null> {
    try {
      const row = await this.prisma.metaLead.create({
        data: { organizationId, leadgenId: event.leadgenId, pageId: event.pageId, formId: event.formId, adId: event.adId },
        select: { id: true },
      });
      return { id: row.id, fresh: true };
    } catch (e) {
      if ((e as { code?: string }).code !== 'P2002') throw e;
    }
    const row = await this.prisma.metaLead.findUnique({ where: { leadgenId: event.leadgenId } });
    if (!row || row.status === 'IMPORTED' || row.status === 'MERGED') return null;
    if (row.status === 'PENDING' && Date.now() - row.updatedAt.getTime() < STALE_PENDING_MS) return null;
    // Retry a failed (or abandoned) attempt; the updatedAt check makes sure only one retry wins.
    const { count } = await this.prisma.metaLead.updateMany({
      where: { id: row.id, status: row.status, updatedAt: row.updatedAt },
      data: { status: 'PENDING' },
    });
    return count ? { id: row.id, fresh: false } : null;
  }

  /** Webhooks have no logged-in user: leads are owned by the organization's first admin. */
  private async actingUser(organizationId: string): Promise<AuthUser> {
    const admin = await this.prisma.membership.findFirst({
      where: { organizationId, role: 'ADMIN' },
      orderBy: { user: { createdAt: 'asc' } },
      select: { userId: true },
    });
    if (!admin) throw new Error('The organization has no admin to own the lead');
    return { userId: admin.userId, organizationId, role: 'ADMIN' };
  }

  private async createLead(user: AuthUser, m: MappedMetaLead): Promise<{ leadId: string; merged: boolean }> {
    const orgId = user.organizationId;
    const consent = `Submitted ${m.platformLabel === 'Instagram' ? 'an' : 'a'} ${m.platformLabel} lead form on ${new Date().toISOString().slice(0, 10)}`;

    // The same person submitting again (another form or ad) joins their open lead instead of duplicating it.
    if (m.contact.email) {
      const known = await this.prisma.contact.findFirst({
        where: { organizationId: orgId, email: { equals: m.contact.email, mode: 'insensitive' }, company: { leads: { some: { stage: { notIn: ['WON', 'LOST'] } } } } },
        select: { company: { select: { leads: { where: { stage: { notIn: ['WON', 'LOST'] } }, orderBy: { createdAt: 'desc' }, take: 1, select: { id: true } } } } },
      });
      const leadId = known?.company.leads[0]?.id;
      if (leadId) {
        await this.noteRepeat(orgId, leadId, m);
        return { leadId, merged: true };
      }
    }

    try {
      const input = CreateLeadSchema.parse({ company: m.company, contact: m.contact, priority: 'MEDIUM', source: m.source, notes: m.notes });
      const lead = await this.leads.create(user, input);
      await this.prisma.contact.updateMany({ where: { companyId: lead.companyId, name: m.contact.name, consentSource: null }, data: { consentSource: consent } });
      return { leadId: lead.id, merged: false };
    } catch (e) {
      // LeadsService rejects a second open lead for the same company domain: attach the person to that lead.
      const existing = (e as { response?: { leadId?: string } }).response?.leadId;
      if (!existing) throw e;
      const lead = await this.prisma.lead.findUniqueOrThrow({ where: { id: existing }, select: { companyId: true } });
      await this.prisma.contact.create({ data: { ...m.contact, organizationId: orgId, companyId: lead.companyId, consentSource: consent } });
      await this.noteRepeat(orgId, existing, m);
      return { leadId: existing, merged: true };
    }
  }

  private noteRepeat(organizationId: string, leadId: string, m: MappedMetaLead) {
    return this.prisma.activity.create({
      data: { organizationId, leadId, type: 'NOTE', content: `${m.contact.name} submitted ${m.platformLabel === 'Instagram' ? 'an' : 'a'} ${m.platformLabel} lead form.\n${m.notes}`, actorType: 'SYSTEM', actorId: 'meta-lead-ads' },
    });
  }

  /** Agents, optional sequence and the team notification. Failures here never lose the lead. */
  private async afterCreate(user: AuthUser, leadId: string, m: MappedMetaLead, merged: boolean) {
    const orgId = user.organizationId;
    if (!merged) {
      await this.intel.enqueue(
        m.company.website ? { kind: 'research', organizationId: orgId, leadId, thenQualify: true } : { kind: 'qualify', organizationId: orgId, leadId },
      );
      if (m.company.website) {
        await this.audits.create(user, { url: m.company.website, leadId }).catch((e) => this.logger.warn(`Could not start audit for ${m.company.website}: ${(e as Error).message}`));
      }
      await this.enrollInSequence(user, leadId, m);
    }
    await this.notifications.notify({
      organizationId: orgId,
      type: 'autopilot',
      title: merged ? `${m.platformLabel} lead form: ${m.contact.name} wrote again` : `New ${m.platformLabel} lead: ${m.company.name}`,
      body: merged
        ? `${m.contact.name} submitted a lead form again; it was added to their existing lead.`
        : `${m.contact.name}${m.contact.email ? ` (${m.contact.email})` : ''} submitted a lead form. The agents are researching and scoring it.`,
      url: `/leads/${leadId}`,
    });
  }

  /** Optional autopilot hook (META_SEQUENCE_ID). The sequence's first email still waits for a person's approval. */
  private async enrollInSequence(user: AuthUser, leadId: string, m: MappedMetaLead) {
    const { sequenceId } = metaLeadsConfig();
    if (!sequenceId) return;
    let problem: string | null = null;
    try {
      const r = await this.sequences.enroll(user, sequenceId, { leadIds: [leadId] });
      if (!r.enrolled.length) problem = r.skipped[0]?.reason ?? 'unknown reason';
    } catch (e) {
      problem = (e as Error).message;
    }
    if (problem) {
      await this.prisma.activity.create({
        data: { organizationId: user.organizationId, leadId, type: 'AUTOPILOT', content: `${m.platformLabel} lead was not added to the outreach sequence: ${problem}.`, actorType: 'AGENT', actorId: 'meta-lead-ads' },
      });
    }
  }

  /** What the setup card shows. Never returns secret values. */
  async status(organizationId: string) {
    const cfg = metaLeadsConfig();
    const linked = cfg.ready && cfg.organizationId === organizationId;
    const where = { organizationId };
    const [byStatus, last7Days, last, sequence, recent] = await Promise.all([
      this.prisma.metaLead.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.metaLead.count({ where: { ...where, status: { in: ['IMPORTED', 'MERGED'] }, createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) } } }),
      this.prisma.metaLead.findFirst({ where, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
      linked && cfg.sequenceId
        ? this.prisma.sequence.findFirst({ where: { id: cfg.sequenceId, organizationId }, select: { id: true, name: true, status: true } })
        : null,
      this.prisma.metaLead.findMany({
        where: { ...where, leadId: { not: null } },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, platform: true, status: true, createdAt: true, lead: { select: { id: true, company: { select: { name: true } } } } },
      }),
    ]);
    const count = (s: string) => byStatus.find((x) => x.status === s)?._count._all ?? 0;
    return {
      configured: cfg.ready,
      /** False when Meta is set up for a different organization than the one you are signed in to. */
      linkedToThisOrganization: linked,
      missing: cfg.missing,
      /** The signed-in organization's id: the value to put in META_ORGANIZATION_ID. */
      organizationId,
      webhookUrl: cfg.webhookUrl,
      pageId: linked ? cfg.pageId : null,
      sequence: linked && cfg.sequenceId ? (sequence ?? { id: cfg.sequenceId, name: null, status: 'NOT_FOUND' }) : null,
      received: { imported: count('IMPORTED'), merged: count('MERGED'), failed: count('FAILED'), last7Days, lastReceivedAt: last?.createdAt ?? null },
      recent: recent.map((r) => ({ id: r.id, platform: r.platform, merged: r.status === 'MERGED', createdAt: r.createdAt, leadId: r.lead?.id ?? null, company: r.lead?.company.name ?? null })),
    };
  }
}
