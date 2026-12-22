import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { PlaceResult } from './places.client';

/**
 * Free business search on OpenStreetMap (no API key):
 *  1. Nominatim turns the location ("Dubai", "Manchester, UK") into an OSM area.
 *  2. Overpass returns businesses in that area matching the query's OSM tags (e.g. amenity=dentist).
 * Data © OpenStreetMap contributors (ODbL). Public servers are fair-use: one geocode + one query per search.
 */

const USER_AGENT = 'BizaffixGrowthPlatform/1.0 (lead discovery)';
const NOMINATIM = process.env.OSM_NOMINATIM_URL ?? 'https://nominatim.openstreetmap.org';
/** Public Overpass servers, tried in order when one is busy or down. Override with OSM_OVERPASS_URL (comma-separated). */
const OVERPASS_SERVERS = (
  process.env.OSM_OVERPASS_URL ??
  [
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ].join(',')
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

type Tag = [key: string, value: string];

/** Plain-language business types -> OSM tags. First matching rule wins; several tags per rule are OR-ed. */
const RULES: { re: RegExp; tags: Tag[] }[] = [
  { re: /dent(al|ist)/, tags: [['amenity', 'dentist'], ['healthcare', 'dentist']] },
  { re: /physio/, tags: [['healthcare', 'physiotherapist']] },
  { re: /veterinar|\bvets?\b|animal (clinic|hospital)/, tags: [['amenity', 'veterinary']] },
  { re: /hospital/, tags: [['amenity', 'hospital']] },
  { re: /pharmac|chemist|drugstore/, tags: [['amenity', 'pharmacy']] },
  { re: /\bclinics?\b|medical (cent|center)|polyclinic/, tags: [['amenity', 'clinic'], ['healthcare', 'clinic']] },
  { re: /doctor|\bgps?\b|physician/, tags: [['amenity', 'doctors'], ['healthcare', 'doctor']] },
  { re: /optic|optician|eye ?care/, tags: [['shop', 'optician']] },
  { re: /real ?estate|estate agen|realtor|property|properties/, tags: [['office', 'estate_agent']] },
  { re: /law(yer| firm)|solicitor|attorney|legal/, tags: [['office', 'lawyer']] },
  { re: /accountan|accounting|bookkeep|\btax\b|audit firm/, tags: [['office', 'accountant'], ['office', 'tax_advisor']] },
  { re: /insurance/, tags: [['office', 'insurance']] },
  { re: /\bbanks?\b/, tags: [['amenity', 'bank']] },
  { re: /architect/, tags: [['office', 'architect']] },
  { re: /travel/, tags: [['shop', 'travel_agency'], ['office', 'travel_agent']] },
  { re: /marketing|advertising|agency/, tags: [['office', 'advertising_agency']] },
  { re: /software|\bit\b|tech(nology)? compan|web design|digital/, tags: [['office', 'it'], ['office', 'telecommunication']] },
  { re: /construct|contractor|builder/, tags: [['office', 'construction_company'], ['craft', 'builder']] },
  { re: /logistic|courier|freight|shipping/, tags: [['office', 'logistics'], ['office', 'courier']] },
  { re: /cowork/, tags: [['amenity', 'coworking_space'], ['office', 'coworking']] },
  { re: /restaurant/, tags: [['amenity', 'restaurant']] },
  { re: /\bcafes?\b|coffee/, tags: [['amenity', 'cafe']] },
  { re: /\bbars?\b|\bpubs?\b/, tags: [['amenity', 'bar'], ['amenity', 'pub']] },
  { re: /hotel|resort/, tags: [['tourism', 'hotel']] },
  { re: /\bgyms?\b|fitness/, tags: [['leisure', 'fitness_centre']] },
  { re: /hair|barber/, tags: [['shop', 'hairdresser']] },
  { re: /beauty|salon|\bspas?\b|nail/, tags: [['shop', 'beauty']] },
  { re: /kindergarten|nursery|daycare|pre-?school/, tags: [['amenity', 'kindergarten']] },
  { re: /universit|college/, tags: [['amenity', 'university'], ['amenity', 'college']] },
  { re: /school|academy|tuition|training cent/, tags: [['amenity', 'school'], ['amenity', 'language_school'], ['office', 'educational_institution']] },
  { re: /car (repair|service)|garage|mechanic|auto repair/, tags: [['shop', 'car_repair']] },
  { re: /car deal|car showroom|auto deal/, tags: [['shop', 'car']] },
  { re: /bakery|bakeries/, tags: [['shop', 'bakery']] },
  { re: /supermarket|grocer/, tags: [['shop', 'supermarket']] },
  { re: /cloth|fashion|boutique/, tags: [['shop', 'clothes']] },
  { re: /furniture/, tags: [['shop', 'furniture']] },
  { re: /electronic|mobile shop|phone shop/, tags: [['shop', 'electronics'], ['shop', 'mobile_phone']] },
  { re: /jewel/, tags: [['shop', 'jewelry']] },
  { re: /florist|flower/, tags: [['shop', 'florist']] },
];

/** Business-like keys used when we fall back to a name search. */
const BUSINESS_KEYS = 'amenity|shop|office|craft|healthcare|tourism|leisure';

export function tagsForQuery(query: string): Tag[] | null {
  const q = query.toLowerCase();
  return RULES.find((r) => r.re.test(q))?.tags ?? null;
}

/** Keeps only letters, digits, spaces, "-" and "&" so user text is safe inside an Overpass regex string. */
const esc = (s: string) => s.replace(/[^\p{L}\p{N} &-]/gu, ' ').replace(/\s+/g, ' ').trim();

/** Overpass QL for the query inside an area (or bbox when the place is just a point). */
export function buildOverpassQuery(query: string, scope: { areaId: number } | { bbox: [number, number, number, number] }, limit = 100): string {
  const where = 'areaId' in scope ? '(area.a)' : `(${scope.bbox.join(',')})`;
  const tags = tagsForQuery(query);
  const selectors = tags
    ? tags.map(([k, v]) => `nwr["${k}"="${v}"]["name"]${where};`)
    : [`nwr["name"~"${esc(query)}",i][~"^(${BUSINESS_KEYS})$"~"."]${where};`];
  return `[out:json][timeout:50];${'areaId' in scope ? `area(id:${scope.areaId})->.a;` : ''}(${selectors.join('')});out center tags ${limit};`;
}

interface OsmElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  tags?: Record<string, string>;
}

const label = (v: string) => v.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** Mailbox providers: an address there says nothing about the business's own domain. */
const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|aol|proton|protonmail|gmx|mail|zoho|yandex|rediffmail|btinternet|sky|emirates|eim)\./i;

const asUrl = (v: string) => {
  const first = v.split(/[;\s]/)[0];
  return /^https?:\/\//i.test(first) ? first : `https://${first}`;
};

/** A social tag is either a full link or just the page name / @handle. */
const socialUrl = (host: string, v: string) => (/^https?:\/\//i.test(v) || v.includes(`${host}/`) ? asUrl(v) : `https://www.${host}/${v.replace(/^@/, '')}`);

/**
 * The business's website from its OSM tags, most reliable first: a website tag, then the domain of
 * its own email address, then a social page. Null means OpenStreetMap has nothing on record,
 * which is common and does not mean the business has no website.
 */
function website(t: Record<string, string>): string | null {
  const w = t.website ?? t['contact:website'] ?? t.url ?? t['contact:url'] ?? t['website:en'] ?? t['operator:website'] ?? t['brand:website'];
  if (w?.trim()) return asUrl(w.trim());

  const mailDomain = (t.email ?? t['contact:email'])?.split(/[;,\s]/)[0].split('@')[1]?.toLowerCase();
  if (mailDomain && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(mailDomain) && !FREE_MAIL.test(mailDomain)) return `https://${mailDomain}`;

  const fb = t['contact:facebook'] ?? t.facebook;
  if (fb?.trim()) return socialUrl('facebook.com', fb.trim());
  const ig = t['contact:instagram'] ?? t.instagram;
  if (ig?.trim()) return socialUrl('instagram.com', ig.trim());
  return null;
}

/** Maps an Overpass element to the same shape as a Google Places result. */
export function mapElement(el: OsmElement, ctx: { city: string | null; country: string | null }): PlaceResult | null {
  const t = el.tags ?? {};
  const name = t['name:en'] || t.name;
  if (!name) return null;
  const key = ['amenity', 'healthcare', 'shop', 'office', 'craft', 'tourism', 'leisure'].find((k) => t[k]);
  const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
  const city = t['addr:city'] ?? ctx.city;
  const address = [street, t['addr:city'], t['addr:postcode']].filter(Boolean).join(', ') || null;
  const disused = Object.keys(t).some((k) => k.startsWith('disused:') || k.startsWith('abandoned:'));
  const site = website(t);
  return {
    placeId: `osm:${el.type}/${el.id}`,
    name,
    address,
    website: site,
    ...(site ? {} : { websiteUnknown: true }),
    phone: t.phone ?? t['contact:phone'] ?? t['contact:mobile'] ?? null,
    rating: null,
    reviewCount: null,
    category: key ? label(t[key]) : null,
    types: key ? [`${key}=${t[key]}`] : [],
    city,
    country: ctx.country,
    businessStatus: disused ? 'CLOSED_PERMANENTLY' : null,
    mapsUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
  };
}

@Injectable()
export class OsmClient {
  private readonly logger = new Logger(OsmClient.name);

  async search(query: string, location: string | undefined, max = 60): Promise<PlaceResult[]> {
    if (!location?.trim()) throw new BadRequestException('OpenStreetMap search needs a location (city or area), e.g. "Dubai" or "Manchester, UK".');
    const place = await this.geocode(location);

    // Bounding-box queries are much lighter for the public servers than area (boundary) queries,
    // which often time out. The box can include a little of the neighbouring area; that's fine for prospecting.
    // Overpass gives the most results but its free servers are often overloaded; Nominatim (max 40) is the backup.
    let elements: (OsmElement & { city?: string | null })[];
    try {
      elements = (await this.overpass(buildOverpassQuery(query, { bbox: place.bbox }, max * 2))).elements ?? [];
    } catch (e) {
      this.logger.warn(`Overpass unavailable, using Nominatim instead: ${(e as Error).message}`);
      elements = await this.nominatimSearch(query, place.bbox);
    }

    const seen = new Set<string>();
    const out: PlaceResult[] = [];
    for (const el of elements) {
      const p = mapElement(el, { city: el.city ?? place.city, country: place.country });
      if (!p) continue;
      const k = `${p.name.toLowerCase()}|${p.address ?? ''}`; // same business mapped as node and building
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(p);
    }
    // Most useful first: businesses with a website, then a phone.
    out.sort((a, b) => Number(!!b.website) - Number(!!a.website) || Number(!!b.phone) - Number(!!a.phone));
    return out.slice(0, max);
  }

  /** Runs the query on the first public server that answers; busy/down servers are skipped. */
  /** Servers that failed recently (url -> time). They are tried last for a few minutes. */
  private readonly failedAt = new Map<string, number>();

  private async overpass(data: string): Promise<{ elements?: OsmElement[] }> {
    const failures: string[] = [];
    const recent = (u: string) => Date.now() - (this.failedAt.get(u) ?? 0) < 5 * 60_000;
    // Skip servers that failed in the last 5 minutes, so the Nominatim backup answers quickly while they recover.
    const order = OVERPASS_SERVERS.filter((u) => !recent(u));
    if (!order.length) throw new ServiceUnavailableException('All OpenStreetMap servers failed recently');
    const deadline = Date.now() + 35_000;
    for (const url of order) {
      const remaining = deadline - Date.now();
      if (remaining < 3_000) break;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': USER_AGENT },
          body: new URLSearchParams({ data }),
          signal: AbortSignal.timeout(remaining),
        });
        if (res.ok) {
          this.failedAt.delete(url);
          return (await res.json()) as { elements?: OsmElement[] };
        }
        failures.push(`${new URL(url).host}: ${res.status}`);
        if (res.status === 400) break; // bad query: other servers would reject it too
      } catch (e) {
        failures.push(`${new URL(url).host}: ${(e as Error).name === 'TimeoutError' ? 'timeout' : (e as Error).message}`);
      }
      this.failedAt.set(url, Date.now());
    }
    this.logger.warn(`All OpenStreetMap servers failed: ${failures.join('; ')}`);
    throw new ServiceUnavailableException('The free OpenStreetMap servers are busy right now. Please try again in a few minutes.');
  }

  /** Nominatim's usage policy allows at most 1 request per second. */
  private lastNominatimAt = 0;
  private async nominatim(params: Record<string, string>) {
    const wait = this.lastNominatimAt + 1_100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastNominatimAt = Date.now();
    return fetch(`${NOMINATIM}/search?${new URLSearchParams({ format: 'jsonv2', 'accept-language': 'en', ...params })}`, {
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(20_000),
    });
  }

  /** Backup search: Nominatim finds named places of a type inside the box (up to 40). */
  private async nominatimSearch(query: string, [south, west, north, east]: [number, number, number, number]) {
    const tags = tagsForQuery(query);
    const phrase = tags ? tags[0][1].replace(/_/g, ' ') : query; // "estate_agent" -> "estate agent"
    const res = await this.nominatim({
      q: phrase,
      limit: '40',
      bounded: '1',
      viewbox: `${west},${north},${east},${south}`,
      extratags: '1',
      addressdetails: '1',
      namedetails: '1',
    }).catch((e: Error) => {
      throw new ServiceUnavailableException(`OpenStreetMap search failed: ${e.message}`);
    });
    if (!res.ok) throw new ServiceUnavailableException('The free OpenStreetMap servers are busy right now. Please try again in a few minutes.');
    const hits = (await res.json()) as {
      osm_type: 'node' | 'way' | 'relation';
      osm_id: number;
      category: string;
      type: string;
      extratags?: Record<string, string> | null;
      namedetails?: Record<string, string> | null;
      address?: Record<string, string>;
    }[];
    return hits.map((h) => {
      const a = h.address ?? {};
      const city = a.city ?? a.town ?? a.village ?? null;
      const tagsOut: Record<string, string> = {
        ...(h.extratags ?? {}),
        ...(h.namedetails ?? {}),
        [h.category]: h.type,
        ...(a.road ? { 'addr:street': a.road } : {}),
        ...(a.house_number ? { 'addr:housenumber': a.house_number } : {}),
        ...(a.postcode ? { 'addr:postcode': a.postcode } : {}),
      };
      return { type: h.osm_type, id: h.osm_id, tags: tagsOut, city };
    });
  }

  private async geocode(location: string) {
    const res = await this.nominatim({ q: location, limit: '1', addressdetails: '1' }).catch((e: Error) => {
      throw new ServiceUnavailableException(`Could not look up the location: ${e.message}`);
    });
    if (!res.ok) throw new ServiceUnavailableException(`Location lookup error ${res.status}`);
    const [hit] = (await res.json()) as {
      osm_type: string;
      osm_id: number;
      boundingbox: [string, string, string, string];
      name?: string;
      address?: Record<string, string>;
    }[];
    if (!hit) throw new BadRequestException(`Could not find "${location}" on the map. Try a city name, e.g. "Dubai" or "Leeds, UK".`);
    const [south, north, west, east] = hit.boundingbox.map(Number);
    const a = hit.address ?? {};
    return {
      osm_type: hit.osm_type,
      osm_id: hit.osm_id,
      bbox: [south, west, north, east] as [number, number, number, number],
      city: a.city ?? a.town ?? a.village ?? a.municipality ?? a.state ?? hit.name ?? null,
      country: a.country ?? null,
    };
  }
}
