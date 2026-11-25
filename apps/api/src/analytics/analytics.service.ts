import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { GoogleOAuthService } from './google-oauth.service';
import { ga4Report, listGa4Properties, listSearchConsoleSites, searchConsoleReport } from './google-apis';

@Injectable()
export class AnalyticsService {
  private readonly cache = new Map<string, { at: number; data: unknown }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly oauth: GoogleOAuthService,
  ) {}

  async availableProperties(orgId: string, connectionId: string) {
    const token = await this.oauth.accessToken(orgId, connectionId);
    const [ga4, gsc] = await Promise.allSettled([listGa4Properties(token), listSearchConsoleSites(token)]);
    return {
      ga4Properties: ga4.status === 'fulfilled' ? ga4.value : [],
      searchConsoleSites: gsc.status === 'fulfilled' ? gsc.value : [],
      errors: [ga4, gsc].filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason?.message)),
    };
  }

  async createSite(orgId: string, input: { connectionId: string; name: string; ga4PropertyId?: string; gscSiteUrl?: string }) {
    if (!input.ga4PropertyId && !input.gscSiteUrl) throw new BadRequestException('Choose a GA4 property or a Search Console site');
    const conn = await this.prisma.googleConnection.findFirst({ where: { id: input.connectionId, organizationId: orgId } });
    if (!conn) throw new NotFoundException('Google connection not found');
    return this.prisma.analyticsSite.create({ data: { organizationId: orgId, ...input } });
  }

  listSites(orgId: string) {
    return this.prisma.analyticsSite.findMany({
      where: { organizationId: orgId },
      include: { connection: { select: { email: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  async deleteSite(orgId: string, id: string) {
    const { count } = await this.prisma.analyticsSite.deleteMany({ where: { id, organizationId: orgId } });
    if (!count) throw new NotFoundException('Site not found');
    return { deleted: true };
  }

  /** Combined GA4 + Search Console report, cached for 5 minutes per site/period. */
  async report(orgId: string, siteId: string, days: number) {
    const site = await this.prisma.analyticsSite.findFirst({ where: { id: siteId, organizationId: orgId } });
    if (!site) throw new NotFoundException('Site not found');
    const key = `${siteId}:${days}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.data;

    const token = await this.oauth.accessToken(orgId, site.connectionId);
    const [ga4, gsc] = await Promise.allSettled([
      site.ga4PropertyId ? ga4Report(token, site.ga4PropertyId, days) : Promise.resolve(null),
      site.gscSiteUrl ? searchConsoleReport(token, site.gscSiteUrl, days) : Promise.resolve(null),
    ]);
    const data = {
      site: { id: site.id, name: site.name, ga4PropertyId: site.ga4PropertyId, gscSiteUrl: site.gscSiteUrl },
      days,
      ga4: ga4.status === 'fulfilled' ? ga4.value : null,
      searchConsole: gsc.status === 'fulfilled' ? gsc.value : null,
      errors: [ga4, gsc].filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason?.message)),
      fetchedAt: new Date().toISOString(),
    };
    this.cache.set(key, { at: Date.now(), data });
    return data;
  }
}
