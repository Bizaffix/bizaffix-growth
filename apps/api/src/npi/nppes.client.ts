import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ApiResult, ProviderData, providerFromApi } from './npi.mapper';

/**
 * Live search on the free NPI Registry API (CMS NPPES, no key).
 * One query returns at most 1,200 providers: 200 per page, and the API refuses to skip past 1,000.
 * The API cannot filter or sort by registration date, so callers filter enumeratedAt themselves.
 */
const API_URL = process.env.NPPES_API_URL ?? 'https://npiregistry.cms.hhs.gov/api/';
const PAGE = 200;
const MAX_SKIP = 1000;
export const MAX_API_RESULTS = MAX_SKIP + PAGE;

export interface RegistryQuery {
  /** NUCC classification text, e.g. "Dentist", "Family Medicine". */
  specialty?: string;
  state?: string;
  city?: string;
  postalCode?: string;
  /** 1 = individuals, 2 = organizations */
  entityType?: 1 | 2;
  /** Organization name, or a person's last name. */
  name?: string;
}

/** Builds the API query string; returns null when the API would refuse it (state alone is not enough). */
export function registryParams(q: RegistryQuery, skip = 0): URLSearchParams | null {
  const p = new URLSearchParams({ version: '2.1', limit: String(PAGE), skip: String(skip) });
  if (q.specialty) p.set('taxonomy_description', q.specialty);
  if (q.state) p.set('state', q.state);
  if (q.city) p.set('city', q.city);
  if (q.postalCode) p.set('postal_code', q.postalCode.length < 5 ? `${q.postalCode}*` : q.postalCode);
  if (q.entityType) p.set('enumeration_type', q.entityType === 2 ? 'NPI-2' : 'NPI-1');
  if (q.name) {
    // Organization names allow a trailing wildcard; person searches use the last name.
    if (q.entityType === 1) p.set('last_name', `${q.name}*`);
    else {
      p.set('organization_name', `${q.name}*`);
      p.set('enumeration_type', 'NPI-2');
    }
  }
  const criteria = ['taxonomy_description', 'city', 'postal_code', 'last_name', 'organization_name'].some((k) => p.has(k));
  return criteria ? p : null;
}

@Injectable()
export class NppesClient {
  private readonly logger = new Logger(NppesClient.name);

  /**
   * Fetches every page (up to 1,200 providers). `capped` means the last allowed page was full, so more
   * may exist: the API refuses to skip past 1,000, so exactly 1,200 and "more" look the same.
   */
  async search(q: RegistryQuery): Promise<{ providers: ProviderData[]; capped: boolean }> {
    // A name with no type: search organization names and individuals' last names, then merge.
    if (q.name && !q.entityType) {
      const [orgs, people] = await Promise.all([this.search({ ...q, entityType: 2 }), this.search({ ...q, entityType: 1 })]);
      const seen = new Set<string>();
      const providers = [...orgs.providers, ...people.providers].filter((p) => !seen.has(p.npi) && seen.add(p.npi));
      return { providers, capped: orgs.capped || people.capped };
    }
    if (!registryParams(q)) throw new BadRequestException('Pick a specialty, city, ZIP code or name. The NPI Registry does not allow a search by state alone.');
    const providers: ProviderData[] = [];
    for (let skip = 0; skip <= MAX_SKIP; skip += PAGE) {
      const page = await this.page(registryParams(q, skip)!);
      for (const r of page) {
        const p = providerFromApi(r);
        if (p) providers.push(p);
      }
      if (page.length < PAGE) return { providers, capped: false };
    }
    return { providers, capped: true };
  }

  private async page(params: URLSearchParams): Promise<ApiResult[]> {
    let res: Response;
    try {
      res = await fetch(`${API_URL}?${params}`, {
        headers: { accept: 'application/json', 'user-agent': 'BizaffixGrowthPlatform/1.0 (provider discovery)' },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      this.logger.warn(`NPI Registry request failed: ${(e as Error).message}`);
      throw new ServiceUnavailableException('The NPI Registry did not answer. Try again in a minute.');
    }
    if (!res.ok) throw new ServiceUnavailableException(`The NPI Registry returned an error (${res.status}). Try again later.`);
    const body = (await res.json().catch(() => null)) as { results?: ApiResult[]; Errors?: { description?: string }[] } | null;
    if (body?.Errors?.length) {
      const msg = body.Errors.map((e) => e.description).filter(Boolean).join('; ');
      throw new BadRequestException(`NPI Registry: ${msg || 'search refused'}`);
    }
    return body?.results ?? [];
  }
}
