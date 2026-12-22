import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { LlmService } from '../llm/llm.service';
import { AgentRunService } from '../agents/agent-run.service';
import { IntelService } from '../intel/intel.service';
import { AUDIT_QUEUE, AuditJobData } from './audit.constants';
import { collect, SiteUnavailableError } from './checks/collector';
import { analyze } from './checks/analyzer';
import { generateAiSummary, ruleBasedSummary } from './ai-summary';
import { compareAudits, comparisonHeadline } from './compare';
import { NotificationsService } from '../notifications/notifications.service';
import { SlackService } from '../notifications/slack.service';
import { bookingConfig } from '../booking/booking.utils';
import type { AuditAiSummary, AuditFinding, AuditScores } from '@bizaffix/shared';
import { WebhooksService } from '../webhooks/webhooks.service';

/** Website Audit Agent: collect → analyze → AI summary → save. Runs in the background queue. */
@Processor(AUDIT_QUEUE, { concurrency: 3 })
export class AuditProcessor extends WorkerHost {
  private readonly logger = new Logger(AuditProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
    private readonly agentRuns: AgentRunService,
    private readonly intel: IntelService,
    private readonly notifications: NotificationsService,
    private readonly webhooks: WebhooksService,
    private readonly slack: SlackService,
  ) {
    super();
  }

  /** Daily website check finished: compare with the previous check, save it, and notify the team. */
  private async afterMonitoredCheck(auditId: string, siteId: string) {
    const site = await this.prisma.monitoredSite.findUnique({ where: { id: siteId } });
    const cur = await this.prisma.websiteAudit.findUnique({ where: { id: auditId } });
    if (!site || !cur) return;
    const prev = await this.prisma.websiteAudit.findFirst({
      where: { monitoredSiteId: siteId, status: 'COMPLETED', id: { not: auditId }, createdAt: { lt: cur.createdAt } },
      orderBy: { createdAt: 'desc' },
    });
    const snap = (a: NonNullable<typeof cur>) => ({
      id: a.id,
      overallScore: a.overallScore,
      scores: a.scores as AuditScores | null,
      findings: a.findings as AuditFinding[] | null,
      topPriorities: (a.aiSummary as AuditAiSummary | null)?.topPriorities,
      createdAt: a.createdAt,
    });
    const comparison = compareAudits(snap(cur), prev ? snap(prev) : null);
    await this.prisma.websiteAudit.update({ where: { id: auditId }, data: { comparison: comparison as object } });
    const h = comparisonHeadline(site.name, comparison);
    await this.notifications.notify({ organizationId: site.organizationId, type: 'monitor', title: h.title, body: h.body, url: `/sites?site=${site.id}` });
    await this.slack.send(
      site.organizationId,
      {
        text: `📊 Daily check · ${h.title}`,
        title: `📊 Daily check · ${h.title}`,
        lines: [
          ...(comparison.newIssues.length ? [`*New issues:* ${comparison.newIssues.map((f) => f.title).join('; ')}`] : []),
          ...(comparison.fixedIssues.length ? [`*Fixed:* ${comparison.fixedIssues.map((f) => f.title).join('; ')}`] : []),
          ...(comparison.todo.length ? ['*What to fix today:*', ...comparison.todo.slice(0, 5).map((t, i) => `${i + 1}. ${t.replace(/^NEW · /, '🆕 ')}`)] : ['Nothing important to fix. 👍']),
        ],
        buttons: [{ text: 'Full report', url: `${bookingConfig().publicWebUrl}/audits/${auditId}` }],
      },
      { dailySummary: true },
    );
    await this.webhooks.emit(site.organizationId, 'website.audit_completed', {
      site: { id: site.id, name: site.name, url: site.url },
      auditId,
      score: comparison.score,
      scoreDelta: comparison.scoreDelta,
      counts: comparison.counts,
      newIssues: comparison.newIssues.map((f) => ({ title: f.title, severity: f.severity, category: f.category, recommendation: f.recommendation })),
      fixedIssues: comparison.fixedIssues.map((f) => f.title),
      todo: comparison.todo,
      reportUrl: `${bookingConfig().publicWebUrl}/audits/${auditId}`,
    });
  }

  async process(job: Job<AuditJobData>) {
    const { auditId, organizationId, leadId } = job.data;
    const audit = await this.prisma.websiteAudit.update({
      where: { id: auditId },
      data: { status: 'RUNNING', error: null },
    });

    try {
      const result = await this.agentRuns.run(organizationId, 'website-audit', { auditId, url: audit.url }, async () => {
        const data = await collect(new URL(audit.url));
        const analysis = analyze(data);

        let aiSummary;
        try {
          aiSummary = await generateAiSummary(this.llm, data.page.finalUrl, analysis);
        } catch (e) {
          this.logger.warn(`AI summary failed for ${audit.url}, using rule-based summary: ${(e as Error).message}`);
          aiSummary = ruleBasedSummary(data.page.finalUrl, analysis);
        }

        const { html: _html, ...raw } = data;
        await this.prisma.websiteAudit.update({
          where: { id: auditId },
          data: {
            status: 'COMPLETED',
            overallScore: analysis.overallScore,
            scores: analysis.scores,
            findings: analysis.findings as object[],
            recommendedServices: analysis.recommendedServices as object[],
            techStack: analysis.techStack as object[],
            aiSummary: aiSummary as object,
            rawData: { ...raw, facts: analysis.facts } as object,
            completedAt: new Date(),
          },
        });
        return { overallScore: analysis.overallScore, findings: analysis.findings.length };
      });

      if (audit.monitoredSiteId) {
        await this.afterMonitoredCheck(auditId, audit.monitoredSiteId).catch((e) => this.logger.warn(`Site comparison failed: ${(e as Error).message}`));
      }
      if (leadId) {
        await this.prisma.activity.create({
          data: {
            organizationId,
            leadId,
            type: 'AUDIT',
            content: `Website audit completed: ${result.overallScore}/100 (${result.findings} findings)`,
            meta: { auditId },
            actorType: 'AGENT',
            actorId: 'website-audit',
          },
        });
      }
      // A new audit score changes the lead's opportunity — re-score every lead of this company.
      if (audit.companyId) {
        const leads = await this.prisma.lead.findMany({ where: { companyId: audit.companyId }, select: { id: true } });
        for (const l of leads) await this.intel.enqueue({ kind: 'qualify', organizationId, leadId: l.id });
      }
      return result;
    } catch (e) {
      // A 4xx from the site will not change on retry; 5xx/timeouts might.
      const permanent = e instanceof SiteUnavailableError && e.status < 500;
      const finalAttempt = permanent || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      await this.prisma.websiteAudit.update({
        where: { id: auditId },
        data: { status: finalAttempt ? 'FAILED' : 'QUEUED', error: (e as Error).message },
      });
      if (finalAttempt && audit.monitoredSiteId) {
        const site = await this.prisma.monitoredSite.findUnique({ where: { id: audit.monitoredSiteId } });
        if (site) {
          await this.notifications.notify({
            organizationId,
            type: 'monitor',
            title: `${site.name}: daily check failed`,
            body: `${(e as Error).message.slice(0, 200)}. The site may be down, or blocking the checker.`,
            url: `/sites?site=${site.id}`,
          });
        }
      }
      throw permanent ? new UnrecoverableError((e as Error).message) : e;
    }
  }
}
