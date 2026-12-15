import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '../generated/prisma/client';
import { AuthUser } from '../auth/decorators';
import { AgentRunService } from '../agents/agent-run.service';
import { LeadsService } from '../leads/leads.service';
import { IntelService } from '../intel/intel.service';
import { NppesClient } from './nppes.client';
import { NppesFeedService, toRow } from './nppes-feed.service';
import { GeocoderService } from './geocoder.service';
import { specialtyOptions, taxonomyCodesFor } from './taxonomy';
import { Location, TaxonomyEntry, toCsv } from './npi.mapper';
import { ProviderFilter, RegistrySearchSchema } from './npi.schemas';

const MAP_LIMIT = 3000;
const EXPORT_LIMIT = 10_000;
export const npiRef = (npi: string) => `npi:${npi}`;
export const registryUrl = (npi: string) => `https://npiregistry.cms.hhs.gov/provider-view/${npi}`;

const listSelect = {
  npi: true,
  entityType: true,
  name: true,
  credential: true,
  taxonomyCode: true,
  taxonomyLabel: true,
  taxonomyGroup: true,
  address1: true,
  address2: true,
  city: true,
  state: true,
  postalCode: true,
  phone: true,
  enumeratedAt: true,
  latitude: true,
  longitude: true,
  officialName: true,
  officialTitle: true,
  otherLocations: true,
} satisfies Prisma.NpiProviderSelect;

@Injectable()
export class NpiService {
  private readonly logger = new Logger(NpiService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: NppesClient,
    private readonly feed: NppesFeedService,
    private readonly geocoder: GeocoderService,
    private readonly agentRuns: AgentRunService,
    private readonly leads: LeadsService,
    private readonly intel: IntelService,
  ) {}

  async status() {
    const week = new Date(Date.now() - 7 * 86_400_000);
    const [lastRun, total, newThisWeek, geocodePending] = await Promise.all([
      this.prisma.npiFeedRun.findFirst({ orderBy: { startedAt: 'desc' } }),
      this.prisma.npiProvider.count(),
      this.prisma.npiProvider.count({ where: { enumeratedAt: { gte: week }, deactivatedAt: null } }),
      this.prisma.npiProvider.count({ where: { geocodeStatus: null } }),
    ]);
    return { lastRun, total, newThisWeek, geocodePending, feedChecking: this.feed.busy };
  }

  taxonomies() {
    return specialtyOptions();
  }

  /** Builds the provider query. CRM filtering needs the org's NPI references, so it is async. */
  private async where(orgId: string, f: ProviderFilter): Promise<Prisma.NpiProviderWhereInput> {
    const codes = taxonomyCodesFor(f);
    const and: Prisma.NpiProviderWhereInput[] = [{ deactivatedAt: null }];
    if (f.registeredWithinDays) and.push({ enumeratedAt: { gte: new Date(Date.now() - f.registeredWithinDays * 86_400_000) } });
    if (codes) and.push({ taxonomyCode: { in: codes } });
    if (f.entityType) and.push({ entityType: f.entityType });
    if (f.state) and.push({ state: f.state });
    if (f.city) and.push({ city: { equals: f.city, mode: 'insensitive' } });
    if (f.q) and.push(/^\d{10}$/.test(f.q) ? { npi: f.q } : { name: { contains: f.q, mode: 'insensitive' } });
    if (f.notInCrm) {
      const refs = await this.prisma.company.findMany({
        where: { organizationId: orgId, sourceRef: { startsWith: 'npi:' } },
        select: { sourceRef: true },
      });
      if (refs.length) and.push({ npi: { notIn: refs.map((r) => r.sourceRef!.slice(4)) } });
    }
    return { AND: and };
  }

  /** npi -> newest lead id, for providers already in this organization's CRM. */
  private async crmLeads(orgId: string, npis: string[]) {
    if (!npis.length) return new Map<string, string | null>();
    const companies = await this.prisma.company.findMany({
      where: { organizationId: orgId, sourceRef: { in: npis.map(npiRef) } },
      select: { sourceRef: true, leads: { select: { id: true }, orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    return new Map(companies.map((c) => [c.sourceRef!.slice(4), c.leads[0]?.id ?? null]));
  }

  async list(orgId: string, f: ProviderFilter & { page: number; pageSize: number }) {
    const where = await this.where(orgId, f);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.npiProvider.findMany({
        where,
        select: listSelect,
        orderBy: [{ enumeratedAt: 'desc' }, { npi: 'asc' }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
      }),
      this.prisma.npiProvider.count({ where }),
    ]);
    const crm = await this.crmLeads(orgId, items.map((i) => i.npi));
    return {
      items: items.map((i) => ({ ...i, inCrm: crm.has(i.npi), leadId: crm.get(i.npi) ?? null })),
      total,
      page: f.page,
      pageSize: f.pageSize,
    };
  }

  async get(orgId: string, npi: string) {
    const p = await this.prisma.npiProvider.findUnique({ where: { npi } });
    if (!p) throw new NotFoundException('Provider not found');
    const crm = await this.crmLeads(orgId, [npi]);
    return { ...p, inCrm: crm.has(npi), leadId: crm.get(npi) ?? null, registryUrl: registryUrl(npi) };
  }

  /** Geocoded providers for the map (newest first), plus how many matching ones are not on it. */
  async map(orgId: string, f: ProviderFilter) {
    const where = await this.where(orgId, f);
    const [points, total, mapped, pending] = await this.prisma.$transaction([
      this.prisma.npiProvider.findMany({
        where: { AND: [where, { latitude: { not: null } }] },
        select: { npi: true, name: true, entityType: true, taxonomyLabel: true, address1: true, city: true, state: true, postalCode: true, phone: true, enumeratedAt: true, latitude: true, longitude: true },
        orderBy: { enumeratedAt: 'desc' },
        take: MAP_LIMIT,
      }),
      this.prisma.npiProvider.count({ where }),
      this.prisma.npiProvider.count({ where: { AND: [where, { latitude: { not: null } }] } }),
      this.prisma.npiProvider.count({ where: { AND: [where, { geocodeStatus: null }] } }),
    ]);
    const crm = await this.crmLeads(orgId, points.map((p) => p.npi));
    return {
      points: points.map((p) => ({ ...p, leadId: crm.get(p.npi) ?? null, inCrm: crm.has(p.npi) })),
      total,
      mapped,
      pending,
      limit: MAP_LIMIT,
    };
  }

  /** CSV of the selected NPIs, or of everything matching the filters (newest first, capped). */
  async exportCsv(orgId: string, f: Partial<ProviderFilter> & { npis?: string[] }) {
    const where = f.npis ? { npi: { in: f.npis } } : await this.where(orgId, f as ProviderFilter);
    // One extra row tells "exactly the limit" apart from "more than the limit".
    const found = await this.prisma.npiProvider.findMany({ where, orderBy: [{ enumeratedAt: 'desc' }, { npi: 'asc' }], take: EXPORT_LIMIT + 1 });
    const truncated = found.length > EXPORT_LIMIT;
    const rows = found.slice(0, EXPORT_LIMIT);
    const crm = await this.crmLeads(orgId, rows.map((r) => r.npi));
    const header = [
      'NPI', 'Type', 'Name', 'Organization', 'First name', 'Last name', 'Credential',
      'Primary specialty', 'Taxonomy code', 'Specialty group', 'All specialties',
      'Practice address', 'Address line 2', 'City', 'State', 'ZIP', 'Phone', 'Fax',
      'Other practice locations', 'Authorized official', 'Official title', 'Official phone',
      'Registered on', 'Last updated', 'Latitude', 'Longitude', 'In CRM', 'Lead URL path', 'NPI Registry URL',
    ];
    const data = rows.map((r) => [
      r.npi,
      r.entityType === 2 ? 'Organization' : 'Individual',
      r.name,
      r.organizationName,
      r.firstName,
      r.lastName,
      r.credential,
      r.taxonomyLabel,
      r.taxonomyCode,
      r.taxonomyGroup,
      ((r.taxonomies as unknown as TaxonomyEntry[] | null) ?? []).map((t) => t.label ?? t.code).join('; '),
      r.address1,
      r.address2,
      r.city,
      r.state,
      r.postalCode,
      r.phone,
      r.fax,
      ((r.otherLocations as unknown as Location[] | null) ?? []).map((l) => [l.address1, l.city, l.state, l.postalCode].filter(Boolean).join(', ')).join(' | '),
      r.officialName,
      r.officialTitle,
      r.officialPhone,
      r.enumeratedAt,
      r.lastUpdatedAt,
      r.latitude,
      r.longitude,
      crm.has(r.npi) ? 'Yes' : 'No',
      crm.get(r.npi) ? `/leads/${crm.get(r.npi)}` : '',
      registryUrl(r.npi),
    ]);
    return { csv: toCsv(header, data), count: rows.length, truncated };
  }

  /** Live NPI Registry search; results are saved so they can be listed, mapped, exported and imported. */
  async registrySearch(user: AuthUser, q: z.infer<typeof RegistrySearchSchema>) {
    return this.agentRuns.run(user.organizationId, 'npi-registry-search', q, async () => {
      const { providers, capped } = await this.client.search(q);
      const existing = new Map(
        (
          await this.prisma.npiProvider.findMany({
            where: { npi: { in: providers.map((p) => p.npi) } },
            select: { npi: true, address1: true, city: true, state: true, postalCode: true },
          })
        ).map((e) => [e.npi, e]),
      );
      const fresh = providers.filter((p) => !existing.has(p.npi));
      if (fresh.length) await this.prisma.npiProvider.createMany({ data: fresh.map((p) => toRow(p, 'nppes_api')), skipDuplicates: true });
      // Refresh what we already had (the registry is the source of truth), keeping coordinates unless the address moved.
      for (const p of providers) {
        const before = existing.get(p.npi);
        if (!before) continue;
        const { npi, source: _s, ...data } = toRow(p, 'nppes_api');
        const moved = (['address1', 'city', 'state', 'postalCode'] as const).some((k) => (before[k] ?? null) !== (p[k] ?? null));
        await this.prisma.npiProvider.update({
          where: { npi },
          data: { ...data, ...(moved ? { latitude: null, longitude: null, geocodeStatus: null } : {}) },
        });
      }
      this.geocoder.kick();
      const newest = providers.reduce<Date | null>((m, p) => (!m || p.enumeratedAt > m ? p.enumeratedAt : m), null);
      return { found: providers.length, added: fresh.length, capped, newestRegistration: newest };
    });
  }

  /** Adds providers to the CRM as leads (one company per NPI), then queues AI qualification. */
  async import(user: AuthUser, npis: string[]) {
    const providers = await this.prisma.npiProvider.findMany({ where: { npi: { in: npis } } });
    if (!providers.length) throw new BadRequestException('None of those providers were found');
    const results: { npi: string; leadId?: string; error?: string }[] = npis
      .filter((n) => !providers.some((p) => p.npi === n))
      .map((npi) => ({ npi, error: 'Provider not found' }));

    for (const p of providers) {
      try {
        const isOrg = p.entityType === 2;
        const contact = isOrg
          ? p.officialName ? { name: p.officialName, title: p.officialTitle ?? undefined, phone: p.officialPhone ?? undefined } : undefined
          : { name: p.name, title: p.taxonomyLabel ?? undefined, phone: p.phone ?? undefined };
        const location = [p.address1, p.address2, p.city, p.state, p.postalCode].filter(Boolean).join(', ');
        const lead = await this.leads.create(
          user,
          {
            company: {
              name: p.name.slice(0, 200),
              industry: p.taxonomyLabel ?? 'Healthcare',
              country: 'United States',
              city: [p.city, p.state].filter(Boolean).join(', ') || undefined,
              phone: p.phone ?? undefined,
              description: `${isOrg ? 'Healthcare organization' : 'Healthcare provider'} registered with the NPI Registry on ${p.enumeratedAt.toISOString().slice(0, 10)}.`,
            },
            contact,
            priority: 'MEDIUM',
            source: 'npi_registry',
            notes: [
              `NPI ${p.npi} (${registryUrl(p.npi)})`,
              p.taxonomyLabel && `Specialty: ${p.taxonomyLabel}`,
              location && `Practice location: ${location}`,
              `Registered: ${p.enumeratedAt.toISOString().slice(0, 10)}`,
            ].filter(Boolean).join('\n'),
          },
          { sourceRef: npiRef(p.npi) },
        );
        await this.intel
          .enqueue({ kind: 'qualify', organizationId: user.organizationId, leadId: lead.id })
          .catch((e) => this.logger.warn(`Could not queue qualification for ${lead.id}: ${(e as Error).message}`));
        results.push({ npi: p.npi, leadId: lead.id });
      } catch (e) {
        const body = (e as { response?: { leadId?: string; message?: string } }).response;
        results.push({ npi: p.npi, leadId: body?.leadId, error: body?.leadId ? 'Already in CRM' : (body?.message ?? (e as Error).message) });
      }
    }
    return { imported: results.filter((r) => !r.error).length, results };
  }

  /** Admin: look for a new weekly file now instead of waiting for the next scheduled check. */
  runFeed() {
    void this.feed.check();
    return { started: true };
  }
}
