import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { defaultQualificationConfig, QualificationResult, scoreLead } from './qualification';

@Injectable()
export class QualificationService {
  private readonly logger = new Logger(QualificationService.name);

  constructor(private readonly prisma: PrismaService) {}

  async qualify(organizationId: string, leadId: string): Promise<QualificationResult> {
    const lead = await this.prisma.lead.findFirstOrThrow({
      where: { id: leadId, organizationId },
      include: {
        company: {
          include: {
            contacts: { select: { email: true, phone: true, doNotContact: true } },
            audits: { where: { status: 'COMPLETED' }, orderBy: { createdAt: 'desc' }, take: 1, select: { overallScore: true } },
          },
        },
      },
    });
    const c = lead.company;
    const research = (c.researchData ?? null) as { emails?: string[]; likelyNeeds?: unknown[]; estimatedSize?: string } | null;
    const contacts = c.contacts.filter((x) => !x.doNotContact);
    const wonBefore = await this.prisma.lead.count({ where: { companyId: c.id, stage: 'WON', id: { not: leadId } } });

    const result = scoreLead(
      {
        industry: c.industry,
        country: c.country,
        hasWebsite: !!c.website,
        websiteUnknown: !c.website && !!c.sourceRef?.startsWith('osm:'),
        auditScore: c.audits[0]?.overallScore ?? null,
        hasBusinessEmail: contacts.some((x) => x.email) || !!research?.emails?.length,
        hasPhone: !!c.phone || contacts.some((x) => x.phone),
        placeRating: c.placeRating,
        placeReviewCount: c.placeReviewCount,
        likelyNeedsCount: research?.likelyNeeds?.length ?? 0,
        estimatedSize: research?.estimatedSize && research.estimatedSize !== 'Unknown' ? research.estimatedSize : c.size,
        existingCustomer: wonBefore > 0,
      },
      defaultQualificationConfig(),
    );

    // Low-risk automation: promote newly discovered leads that clear the bar. Humans own every later stage.
    const promote = lead.stage === 'DISCOVERED' && result.score >= 60;

    await this.prisma.$transaction(async (tx) => {
      await tx.lead.update({
        where: { id: leadId },
        data: {
          score: result.score,
          priority: result.priority,
          qualification: { reasons: result.reasons, breakdown: result.breakdown } as object,
          qualifiedAt: new Date(),
          ...(promote && { stage: 'QUALIFIED' }),
        },
      });
      // Re-runs (e.g. after research and again after the audit) only log when something changed.
      const changed = lead.score !== result.score || lead.priority !== result.priority || promote;
      if (changed) await tx.activity.create({
        data: {
          organizationId,
          leadId,
          type: 'QUALIFICATION',
          content: `Qualified: ${result.score}/100 → ${result.priority} priority${promote ? ', moved to Qualified' : ''}.\n${result.reasons.join('\n')}`,
          meta: { score: result.score, priority: result.priority },
          actorType: 'AGENT',
          actorId: 'lead-qualification',
        },
      });
    });
    return result;
  }
}
