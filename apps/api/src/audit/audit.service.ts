import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../auth/decorators';
import { domainOf, normalizeUrl } from '../common/url';
import { assertPublicUrl, BlockedUrlError } from './checks/safe-fetch';
import { AUDIT_QUEUE, AuditJobData } from './audit.constants';
import { LeadsService } from '../leads/leads.service';
import { IntelService } from '../intel/intel.service';

@Injectable()
export class AuditService {
  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(AUDIT_QUEUE) private readonly queue: Queue<AuditJobData>,
    private readonly leads: LeadsService,
    private readonly intel: IntelService,
  ) {}

  /** Turns an audited website into a CRM lead and links the audit to the new company. */
  async convertToLead(user: AuthUser, id: string) {
    const audit = await this.prisma.websiteAudit.findFirst({ where: { id, organizationId: user.organizationId } });
    if (!audit) throw new NotFoundException('Audit not found');
    const host = new URL(audit.url).hostname.replace(/^www\./, '');
    const ai = audit.aiSummary as { executiveSummary?: string } | null;

    const lead = await this.leads.create(user, {
      company: { name: host, website: audit.url },
      priority: (audit.overallScore ?? 100) < 60 ? 'HIGH' : 'MEDIUM',
      source: 'website_audit',
      notes: ai?.executiveSummary ? `Audit summary: ${ai.executiveSummary}` : undefined,
    });
    await this.prisma.websiteAudit.update({ where: { id }, data: { companyId: lead.companyId } });
    await this.prisma.activity.create({
      data: {
        organizationId: user.organizationId,
        leadId: lead.id,
        type: 'AUDIT',
        content: `Linked website audit (${audit.overallScore ?? '—'}/100)`,
        meta: { auditId: id },
        actorId: user.userId,
      },
    });
    await this.intel.enqueue({ kind: 'research', organizationId: user.organizationId, leadId: lead.id, thenQualify: true });
    return lead;
  }

  async create(user: AuthUser, input: { url: string; leadId?: string }) {
    let url: URL;
    try {
      url = normalizeUrl(input.url);
      await assertPublicUrl(url);
    } catch (e) {
      const msg = e instanceof BlockedUrlError ? e.message : 'Enter a valid, publicly reachable website URL';
      throw new BadRequestException(msg);
    }

    // Link to a company: via the lead if given, otherwise by matching domain.
    let companyId: string | undefined;
    if (input.leadId) {
      const lead = await this.prisma.lead.findFirst({ where: { id: input.leadId, organizationId: user.organizationId } });
      if (!lead) throw new NotFoundException('Lead not found');
      companyId = lead.companyId;
    } else {
      const domain = domainOf(url.toString());
      const company = domain
        ? await this.prisma.company.findUnique({
            where: { organizationId_domain: { organizationId: user.organizationId, domain } },
          })
        : null;
      companyId = company?.id;
    }

    const audit = await this.prisma.websiteAudit.create({
      data: { organizationId: user.organizationId, url: url.toString(), companyId, createdById: user.userId },
    });
    await this.queue.add(
      'run',
      { auditId: audit.id, organizationId: user.organizationId, leadId: input.leadId },
      { attempts: 2, backoff: { type: 'exponential', delay: 10_000 }, removeOnComplete: 1000, removeOnFail: 1000 },
    );
    return audit;
  }

  /** Daily check of a monitored website (no user involved). */
  async createForSite(site: { id: string; organizationId: string; url: string; createdById: string | null }) {
    const audit = await this.prisma.websiteAudit.create({
      data: { organizationId: site.organizationId, url: site.url, monitoredSiteId: site.id, createdById: site.createdById },
    });
    await this.queue.add(
      'run',
      { auditId: audit.id, organizationId: site.organizationId },
      { attempts: 2, backoff: { type: 'exponential', delay: 60_000 }, removeOnComplete: 1000, removeOnFail: 1000 },
    );
    return audit;
  }

  list(orgId: string) {
    return this.prisma.websiteAudit.findMany({
      // Daily checks of our own sites live on the My Websites page.
      where: { organizationId: orgId, monitoredSiteId: null },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        url: true,
        status: true,
        overallScore: true,
        createdAt: true,
        completedAt: true,
        company: { select: { id: true, name: true } },
      },
    });
  }

  async get(orgId: string, id: string) {
    const audit = await this.prisma.websiteAudit.findFirst({
      where: { id, organizationId: orgId },
      include: { company: { select: { id: true, name: true, leads: { select: { id: true }, take: 1 } } } },
      omit: { rawData: true },
    });
    if (!audit) throw new NotFoundException('Audit not found');
    return audit;
  }
}
