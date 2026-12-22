import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../auth/decorators';
import { AgentRunService } from '../agents/agent-run.service';
import { LeadsService } from '../leads/leads.service';
import { IntelService } from '../intel/intel.service';
import { AuditService } from '../audit/audit.service';
import { domainOf } from '../common/url';
import { PlaceResult, PlacesClient } from './places.client';
import { OsmClient } from './osm.client';

export type DiscoverySource = 'google_maps' | 'openstreetmap';

const RESULT_TTL_DAYS = 30;

export interface DiscoveredPlace extends PlaceResult {
  /** Opportunity flags shown to sales: no website, low rating, etc. */
  signals: string[];
  existingLeadId: string | null;
  importedLeadId?: string;
}

@Injectable()
export class DiscoveryService implements OnModuleInit {
  private readonly logger = new Logger(DiscoveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly places: PlacesClient,
    private readonly osm: OsmClient,
    private readonly agentRuns: AgentRunService,
    private readonly leads: LeadsService,
    private readonly intel: IntelService,
    private readonly audits: AuditService,
  ) {}

  /** Places ToS: content other than place IDs may be cached for at most 30 days. Purge daily. */
  onModuleInit() {
    const purge = () => this.purgeExpired().catch((e) => this.logger.error(e));
    void purge();
    setInterval(purge, 24 * 3600 * 1000).unref();
  }

  async purgeExpired() {
    const cutoff = new Date(Date.now() - RESULT_TTL_DAYS * 24 * 3600 * 1000);
    const [searches, companies] = await this.prisma.$transaction([
      this.prisma.discoverySearch.deleteMany({ where: { expiresAt: { lt: new Date() } } }),
      this.prisma.company.updateMany({
        where: { placeDataFetchedAt: { lt: cutoff } },
        data: { placeRating: null, placeReviewCount: null, placeDataFetchedAt: null },
      }),
    ]);
    if (searches.count || companies.count) {
      this.logger.log(`Purged ${searches.count} expired searches, cleared Places data on ${companies.count} companies`);
    }
  }

  status() {
    return { googlePlacesConfigured: this.places.configured, openStreetMapAvailable: true };
  }

  async search(user: AuthUser, input: { query: string; location?: string; onlyWithoutWebsite?: boolean; source?: DiscoverySource }) {
    const textQuery = input.location ? `${input.query} in ${input.location}` : input.query;
    const orgId = user.organizationId;
    // Default: Google when it has a key, otherwise the free OpenStreetMap search.
    const source: DiscoverySource = input.source ?? (this.places.configured ? 'google_maps' : 'openstreetmap');

    return this.agentRuns.run(orgId, 'maps-discovery', { textQuery, source }, async () => {
      let results = source === 'openstreetmap' ? await this.osm.search(input.query, input.location) : await this.places.searchText(textQuery);
      results = results.filter((p) => p.businessStatus !== 'CLOSED_PERMANENTLY');
      if (input.onlyWithoutWebsite) results = results.filter((p) => !p.website);

      // Mark places already in the CRM (by place_id or website domain).
      const domains = results.map((p) => (p.website ? domainOf(p.website) : null)).filter(Boolean) as string[];
      const existing = await this.prisma.company.findMany({
        where: {
          organizationId: orgId,
          OR: [{ sourceRef: { in: results.map((p) => p.placeId) } }, { domain: { in: domains } }],
        },
        select: { sourceRef: true, domain: true, leads: { select: { id: true }, orderBy: { createdAt: 'desc' }, take: 1 } },
      });

      const enriched: DiscoveredPlace[] = results.map((p) => {
        const d = p.website ? domainOf(p.website) : null;
        const match = existing.find((c) => c.sourceRef === p.placeId || (d && c.domain === d));
        return { ...p, signals: signalsFor(p), existingLeadId: match?.leads[0]?.id ?? null };
      });

      const saved = await this.prisma.discoverySearch.create({
        data: {
          organizationId: orgId,
          query: input.query,
          location: input.location,
          source,
          results: enriched as object[],
          resultCount: enriched.length,
          createdById: user.userId,
          expiresAt: new Date(Date.now() + RESULT_TTL_DAYS * 24 * 3600 * 1000),
        },
      });
      return { id: saved.id, source, results: enriched };
    });
  }

  list(orgId: string) {
    return this.prisma.discoverySearch.findMany({
      where: { organizationId: orgId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, query: true, location: true, source: true, resultCount: true, createdAt: true },
    });
  }

  async get(orgId: string, id: string) {
    const s = await this.prisma.discoverySearch.findFirst({ where: { id, organizationId: orgId } });
    if (!s) throw new NotFoundException('Search not found');
    return s;
  }

  /** Imports selected places as leads, then queues research + qualification for each. */
  async import(user: AuthUser, searchId: string, placeIds: string[]) {
    const search = await this.get(user.organizationId, searchId);
    const results = search.results as unknown as DiscoveredPlace[];
    const selected = results.filter((p) => placeIds.includes(p.placeId));
    if (!selected.length) throw new BadRequestException('No matching places selected');

    const outcome: { placeId: string; leadId?: string; error?: string }[] = [];
    for (const p of selected) {
      if (p.existingLeadId || p.importedLeadId) {
        outcome.push({ placeId: p.placeId, leadId: p.existingLeadId ?? p.importedLeadId, error: 'Already in CRM' });
        continue;
      }
      try {
        const lead = await this.leads.create(user, {
          company: {
            name: p.name,
            website: p.website ?? undefined,
            industry: p.category ?? undefined,
            country: p.country ?? undefined,
            city: p.city ?? undefined,
            phone: p.phone ?? undefined,
          },
          priority: 'MEDIUM',
          source: search.source,
          notes: p.signals.length ? `Discovery signals: ${p.signals.join('; ')}` : undefined,
        });
        const existingCompany = await this.prisma.company.findUniqueOrThrow({ where: { id: lead.companyId } });
        await this.prisma.company.update({
          where: { id: lead.companyId },
          data: {
            // If the company already existed, only fill fields that are still empty.
            industry: existingCompany.industry ?? p.category,
            country: existingCompany.country ?? p.country,
            city: existingCompany.city ?? p.city,
            phone: existingCompany.phone ?? p.phone,
            sourceRef: p.placeId,
            // Google ratings may be cached 30 days (Places terms); OpenStreetMap has none.
            ...(search.source === 'google_maps' ? { placeRating: p.rating, placeReviewCount: p.reviewCount, placeDataFetchedAt: new Date() } : {}),
          },
        });
        await this.intel.enqueue(
          p.website
            ? { kind: 'research', organizationId: user.organizationId, leadId: lead.id, thenQualify: true }
            : { kind: 'qualify', organizationId: user.organizationId, leadId: lead.id },
        );
        // Audit the website too; when it finishes the lead is re-scored with the audit result.
        if (p.website) {
          await this.audits.create(user, { url: p.website, leadId: lead.id }).catch((e) =>
            this.logger.warn(`Could not start audit for ${p.website}: ${(e as Error).message}`),
          );
        }
        p.importedLeadId = lead.id;
        outcome.push({ placeId: p.placeId, leadId: lead.id });
      } catch (e) {
        const body = (e as { response?: { leadId?: string; message?: string } }).response;
        if (body?.leadId) p.existingLeadId = body.leadId;
        outcome.push({ placeId: p.placeId, leadId: body?.leadId, error: body?.message ?? (e as Error).message });
      }
    }
    await this.prisma.discoverySearch.update({ where: { id: searchId }, data: { results: results as object[] } });
    return { imported: outcome.filter((o) => !o.error).length, results: outcome };
  }
}

/** OpenStreetMap has no website on record. That is a gap in the map data, not a fact about the business. */
export const WEBSITE_NOT_LISTED = 'Website not listed on the map (unverified)';

export function signalsFor(p: PlaceResult): string[] {
  const s: string[] = [];
  if (!p.website) s.push(p.websiteUnknown ? WEBSITE_NOT_LISTED : 'No website');
  else if (/facebook\.com|instagram\.com|linktr\.ee|wixsite\.com|business\.site/i.test(p.website)) s.push('Uses a social page or free site builder as website');
  if (p.rating != null && p.rating < 3.8) s.push(`Low rating (${p.rating}★)`);
  if ((p.reviewCount ?? 0) >= 50) s.push(`Established (${p.reviewCount} reviews)`);
  if (!p.phone) s.push('No phone listed');
  return s;
}
