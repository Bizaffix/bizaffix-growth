import { Controller, Get } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser, CurrentUser } from '../auth/decorators';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly prisma: PrismaService) {}

  /** CEO overview: headline counts and recent activity, all computed from recorded data. */
  @Get('overview')
  async overview(@CurrentUser() user: AuthUser) {
    const org = user.organizationId;
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    const [byStage, newLeads30d, audits, avgScore, wonValue, recentActivity] = await Promise.all([
      this.prisma.lead.groupBy({ by: ['stage'], where: { organizationId: org }, _count: { _all: true } }),
      this.prisma.lead.count({ where: { organizationId: org, createdAt: { gte: since } } }),
      this.prisma.websiteAudit.count({ where: { organizationId: org, status: 'COMPLETED' } }),
      this.prisma.websiteAudit.aggregate({
        where: { organizationId: org, status: 'COMPLETED' },
        _avg: { overallScore: true },
      }),
      this.prisma.lead.aggregate({ where: { organizationId: org, stage: 'WON' }, _sum: { dealValue: true } }),
      this.prisma.activity.findMany({
        where: { organizationId: org },
        orderBy: { createdAt: 'desc' },
        take: 10,
        include: { lead: { select: { id: true, company: { select: { name: true } } } } },
      }),
    ]);

    const count = (stages: string[]) =>
      byStage.filter((g) => stages.includes(g.stage)).reduce((s, g) => s + g._count._all, 0);

    return {
      totals: {
        leads: count(byStage.map((g) => g.stage)),
        newLeads30d,
        qualified: count(['QUALIFIED', 'OUTREACH', 'INTERESTED', 'MEETING_BOOKED', 'PROPOSAL', 'NEGOTIATION', 'WON']),
        interested: count(['INTERESTED', 'MEETING_BOOKED', 'PROPOSAL', 'NEGOTIATION']),
        meetingsBooked: count(['MEETING_BOOKED']),
        won: count(['WON']),
        revenueWon: Number(wonValue._sum.dealValue ?? 0),
        auditsCompleted: audits,
        avgAuditScore: avgScore._avg.overallScore ? Math.round(avgScore._avg.overallScore) : null,
      },
      recentActivity,
    };
  }
}
