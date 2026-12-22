import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../auth/decorators';
import { AgentRunService } from '../agents/agent-run.service';
import { DiscoveryService } from '../discovery/discovery.service';
import { SequencesService } from '../outreach/sequences.service';
import { outreachConfig } from '../outreach/outreach.config';
import { nextDailyRun } from './autopilot.schedule';
import { NotificationsService } from '../notifications/notifications.service';
import { WebhooksService } from '../webhooks/webhooks.service';

export const RuleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean().default(true),
  source: z.enum(['openstreetmap', 'google_maps']).default('openstreetmap'),
  query: z.string().trim().min(2).max(200),
  location: z.string().trim().min(2).max(200),
  onlyWithoutWebsite: z.boolean().default(false),
  maxNewLeads: z.number().int().min(1).max(50).default(10),
  minScore: z.number().int().min(0).max(100).default(60),
  sequenceId: z.string().nullable().optional(),
  runHour: z.number().int().min(0).max(23).default(9),
});
export type RuleInput = z.infer<typeof RuleSchema>;

/** Agents need this long after import (research, audit, scoring) before a lead is checked for outreach. */
const SETTLE_MS = 10 * 60_000;
/** Leads not settled after this long are checked anyway with whatever data exists. */
const GIVE_UP_MS = 2 * 3_600_000;

/**
 * Autopilot: runs each rule once a day (search → import → agents), then adds leads that scored
 * high enough and have an email to the rule's outreach sequence. First emails still wait for approval.
 */
@Injectable()
export class AutopilotService {
  private readonly logger = new Logger(AutopilotService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agentRuns: AgentRunService,
    private readonly discovery: DiscoveryService,
    private readonly sequences: SequencesService,
    private readonly notifications: NotificationsService,
    private readonly webhooks: WebhooksService,
  ) {}

  /* ---------------- Rules ---------------- */

  async list(orgId: string) {
    const rules = await this.prisma.autopilotRule.findMany({
      where: { organizationId: orgId },
      orderBy: { createdAt: 'asc' },
      include: { sequence: { select: { id: true, name: true, status: true } } },
    });
    return Promise.all(rules.map(async (r) => ({ ...r, funnel: await this.funnel(r.id, r.minScore) })));
  }

  /** found → qualified → in outreach → replied → interested, for leads this rule brought in. */
  private async funnel(ruleId: string, minScore: number) {
    const [found, qualified, enrolled, replied, interested] = await Promise.all([
      this.prisma.lead.count({ where: { autopilotRuleId: ruleId } }),
      this.prisma.lead.count({ where: { autopilotRuleId: ruleId, score: { gte: minScore } } }),
      this.prisma.lead.count({ where: { autopilotRuleId: ruleId, enrollments: { some: {} } } }),
      this.prisma.lead.count({ where: { autopilotRuleId: ruleId, enrollments: { some: { status: 'REPLIED' } } } }),
      this.prisma.lead.count({ where: { autopilotRuleId: ruleId, stage: { in: ['INTERESTED', 'MEETING_BOOKED', 'PROPOSAL', 'NEGOTIATION', 'WON'] } } }),
    ]);
    return { found, qualified, enrolled, replied, interested };
  }

  private async checkSequence(orgId: string, sequenceId: string | null | undefined) {
    if (!sequenceId) return;
    const s = await this.prisma.sequence.findFirst({ where: { id: sequenceId, organizationId: orgId }, select: { status: true } });
    if (!s) throw new BadRequestException('Sequence not found');
    if (s.status === 'ARCHIVED') throw new BadRequestException('That sequence is archived');
  }

  async create(user: AuthUser, input: RuleInput) {
    await this.checkSequence(user.organizationId, input.sequenceId);
    return this.prisma.autopilotRule.create({
      data: {
        ...input,
        sequenceId: input.sequenceId ?? null,
        organizationId: user.organizationId,
        createdById: user.userId,
        nextRunAt: input.enabled ? nextDailyRun(input.runHour, outreachConfig().timezone) : null,
      },
    });
  }

  async update(user: AuthUser, id: string, input: RuleInput) {
    const r = await this.own(user.organizationId, id);
    await this.checkSequence(user.organizationId, input.sequenceId);
    const reschedule = input.enabled && (!r.enabled || r.runHour !== input.runHour || !r.nextRunAt);
    // Sequence newly attached or changed: give recent leads that were never emailed another check.
    if (input.sequenceId && input.sequenceId !== r.sequenceId) {
      await this.prisma.lead.updateMany({
        where: { autopilotRuleId: id, enrollments: { none: {} }, createdAt: { gte: new Date(Date.now() - 14 * 86_400_000) } },
        data: { autopilotCheckedAt: null },
      });
    }
    return this.prisma.autopilotRule.update({
      where: { id },
      data: {
        ...input,
        sequenceId: input.sequenceId ?? null,
        nextRunAt: !input.enabled ? null : reschedule ? nextDailyRun(input.runHour, outreachConfig().timezone) : r.nextRunAt,
      },
    });
  }

  async remove(orgId: string, id: string) {
    await this.own(orgId, id);
    await this.prisma.autopilotRule.delete({ where: { id } });
    return { deleted: true };
  }

  private async own(orgId: string, id: string) {
    const r = await this.prisma.autopilotRule.findFirst({ where: { id, organizationId: orgId } });
    if (!r) throw new NotFoundException('Autopilot rule not found');
    return r;
  }

  /* ---------------- Running ---------------- */

  /** Called every few minutes by the worker: run due rules, then enroll leads whose agents finished. */
  async tick() {
    const due = await this.prisma.autopilotRule.findMany({
      where: { enabled: true, nextRunAt: { lte: new Date() } },
      select: { id: true, nextRunAt: true, runHour: true },
    });
    for (const r of due) {
      // Claim: schedule the next run first so a slow run can't be started twice.
      const { count } = await this.prisma.autopilotRule.updateMany({
        where: { id: r.id, nextRunAt: r.nextRunAt },
        data: { nextRunAt: nextDailyRun(r.runHour, outreachConfig().timezone) },
      });
      if (count) await this.runRule(r.id).catch((e) => this.logger.error(`Autopilot rule ${r.id} failed: ${(e as Error).message}`));
    }
    await this.enrollSettledLeads();
  }

  /** Manual "Run now". */
  async runNow(user: AuthUser, id: string) {
    await this.own(user.organizationId, id);
    return this.runRule(id);
  }

  private async runRule(id: string) {
    const rule = await this.prisma.autopilotRule.findUniqueOrThrow({ where: { id } });
    const user: AuthUser = { userId: rule.createdById ?? '', organizationId: rule.organizationId, role: 'ADMIN' };
    const startedAt = new Date();
    try {
      const summary = await this.agentRuns.run(rule.organizationId, 'autopilot', { ruleId: rule.id, query: rule.query, location: rule.location }, async () => {
        const search = await this.discovery.search(user, {
          query: rule.query,
          location: rule.location,
          onlyWithoutWebsite: rule.onlyWithoutWebsite,
          source: rule.source as 'openstreetmap' | 'google_maps',
        });
        // New businesses only; ones with a website first (research can find their email).
        const fresh = search.results.filter((p) => !p.existingLeadId);
        fresh.sort((a, b) => Number(!!b.website) - Number(!!a.website));
        const pick = fresh.slice(0, rule.maxNewLeads).map((p) => p.placeId);
        let imported = 0;
        if (pick.length) {
          const res = await this.discovery.import(user, search.id, pick);
          const leadIds = res.results.filter((x) => x.leadId && !x.error).map((x) => x.leadId!) as string[];
          await this.prisma.lead.updateMany({ where: { id: { in: leadIds } }, data: { autopilotRuleId: rule.id } });
          imported = leadIds.length;
        }
        return { found: search.results.length, new: fresh.length, imported };
      });
      await this.prisma.autopilotRule.update({ where: { id }, data: { lastRunAt: startedAt, lastResult: { ok: true, ...summary } } });
      await this.webhooks.emit(rule.organizationId, 'autopilot.run_completed', {
        rule: { id: rule.id, name: rule.name, query: rule.query, location: rule.location, source: rule.source },
        ...summary,
      });
      if (summary.imported > 0) {
        await this.notifications.notify({
          organizationId: rule.organizationId,
          type: 'autopilot',
          title: `Autopilot found ${summary.imported} new lead${summary.imported === 1 ? '' : 's'}`,
          body: `“${rule.query}” in ${rule.location}: ${summary.imported} imported. The agents are researching and scoring them${rule.sequenceId ? '; qualified ones will be drafted for your approval' : ''}.`,
          url: '/autopilot',
        });
      }
      return summary;
    } catch (e) {
      const message = (e as Error).message;
      // A failed search (e.g. free map servers busy) is retried in an hour instead of tomorrow.
      await this.prisma.autopilotRule.update({
        where: { id },
        data: { lastRunAt: startedAt, lastResult: { ok: false, error: message.slice(0, 300) }, nextRunAt: new Date(Date.now() + 3_600_000) },
      });
      await this.notifications.notify({
        organizationId: rule.organizationId,
        type: 'problem',
        title: `Autopilot search failed: ${rule.name}`,
        body: `${message.slice(0, 160)} It will try again in an hour.`,
        url: '/autopilot',
      });
      throw e;
    }
  }

  /** Adds settled, high-scoring autopilot leads to their rule's sequence (each lead is checked once). */
  async enrollSettledLeads() {
    const now = Date.now();
    const leads = await this.prisma.lead.findMany({
      where: {
        // Leads of rules without a sequence (or paused) wait, so attaching a sequence later still emails them.
        autopilotRule: { is: { enabled: true, sequenceId: { not: null } } },
        autopilotCheckedAt: null,
        createdAt: { lte: new Date(now - SETTLE_MS) },
        OR: [{ qualifiedAt: { not: null } }, { createdAt: { lte: new Date(now - GIVE_UP_MS) } }],
      },
      include: { autopilotRule: true },
      take: 100,
    });
    for (const lead of leads) {
      const rule = lead.autopilotRule!;
      await this.prisma.lead.update({ where: { id: lead.id }, data: { autopilotCheckedAt: new Date() } });
      const reason =
        !rule.enabled ? 'rule is paused'
        : !rule.sequenceId ? 'rule has no sequence'
        : (lead.score ?? 0) < rule.minScore ? `score ${lead.score ?? 0} is below ${rule.minScore}`
        : ['WON', 'LOST'].includes(lead.stage) ? 'lead is closed'
        : null;
      if (reason) {
        await this.note(lead.organizationId, lead.id, `Autopilot did not start outreach: ${reason}.`);
        continue;
      }
      const user: AuthUser = { userId: rule.createdById ?? '', organizationId: rule.organizationId, role: 'ADMIN' };
      try {
        const r = await this.sequences.enroll(user, rule.sequenceId!, { leadIds: [lead.id] });
        if (!r.enrolled.length) await this.note(lead.organizationId, lead.id, `Autopilot could not start outreach: ${r.skipped[0]?.reason ?? 'unknown reason'}.`);
      } catch (e) {
        await this.note(lead.organizationId, lead.id, `Autopilot could not start outreach: ${(e as Error).message}.`);
      }
    }
  }

  private note(organizationId: string, leadId: string, content: string) {
    return this.prisma.activity.create({ data: { organizationId, leadId, type: 'AUTOPILOT', content, actorType: 'AGENT', actorId: 'autopilot' } });
  }
}
