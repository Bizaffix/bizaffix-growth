import { taxonomy } from './taxonomy';

/** One provider as stored in NpiProvider (everything except bookkeeping columns). */
export interface ProviderData {
  npi: string;
  entityType: number;
  name: string;
  organizationName: string | null;
  firstName: string | null;
  lastName: string | null;
  credential: string | null;
  taxonomyCode: string | null;
  taxonomyLabel: string | null;
  taxonomyGroup: string | null;
  taxonomies: TaxonomyEntry[];
  address1: string | null;
  address2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  phone: string | null;
  fax: string | null;
  otherLocations: Location[];
  officialName: string | null;
  officialTitle: string | null;
  officialPhone: string | null;
  enumeratedAt: Date;
  lastUpdatedAt: Date | null;
  deactivatedAt: Date | null;
}

export interface TaxonomyEntry {
  code: string;
  label: string | null;
  primary: boolean;
  license: string | null;
  state: string | null;
}

export interface Location {
  address1: string | null;
  address2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  phone: string | null;
}

const clean = (v: unknown): string | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s && s !== '--' ? s : null;
};

/** "8282634551" -> "828-263-4551"; leaves anything else as given. */
export function formatPhone(v: unknown): string | null {
  const s = clean(v);
  if (!s) return null;
  const d = s.replace(/\D/g, '');
  return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : s;
}

/** "828342117" -> "82834-2117". */
export function formatZip(v: unknown): string | null {
  const s = clean(v);
  if (!s) return null;
  return /^\d{9}$/.test(s) ? `${s.slice(0, 5)}-${s.slice(5)}` : s;
}

/** Parses "MM/DD/YYYY" (CMS files) or "YYYY-MM-DD" (API) to a UTC date. */
export function parseDate(v: unknown): Date | null {
  const s = clean(v);
  if (!s) return null;
  let m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (m) return new Date(Date.UTC(+m[3], +m[1] - 1, +m[2]));
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return null;
}

/** NPPES stores names in capitals; "JOHN O'NEIL-SMITH" -> "John O'Neil-Smith". */
export function titleCase(v: string | null): string | null {
  if (!v) return v;
  if (v !== v.toUpperCase()) return v;
  return v.toLowerCase().replace(/(^|[\s\-'/(.&])([a-z])/g, (_, p: string, c: string) => p + c.toUpperCase())
    .replace(/\b(Llc|Pllc|Pc|Pa|Lp|Llp|Inc|Md|Dds|Dmd|Mds|Np|Rn|Lpn|Lcsw|Lpc|Lmft|Phd|Psyd|Dpt|Dpm|Aprn|Fnp|Crna|Ii|Iii|Iv|Usa)\b/g, (w) => w.toUpperCase());
}

export function displayName(p: { entityType: number; organizationName: string | null; firstName: string | null; lastName: string | null; credential: string | null }): string {
  if (p.entityType === 2) return p.organizationName ?? 'Unnamed organization';
  const person = [p.firstName, p.lastName].filter(Boolean).join(' ') || 'Unnamed provider';
  return p.credential ? `${person}, ${p.credential}` : person;
}

function primaryTaxonomy(list: TaxonomyEntry[]) {
  const primary = list.find((t) => t.primary) ?? list[0];
  const t = taxonomy(primary?.code);
  return {
    taxonomyCode: primary?.code ?? null,
    taxonomyLabel: t?.label ?? primary?.label ?? null,
    taxonomyGroup: t?.group ?? null,
  };
}

function finish(p: Omit<ProviderData, 'name' | 'taxonomyCode' | 'taxonomyLabel' | 'taxonomyGroup'>): ProviderData {
  const named = {
    ...p,
    organizationName: titleCase(p.organizationName),
    firstName: titleCase(p.firstName),
    lastName: titleCase(p.lastName),
    city: titleCase(p.city),
    officialName: titleCase(p.officialName),
    officialTitle: titleCase(p.officialTitle),
  };
  return { ...named, name: displayName(named), ...primaryTaxonomy(p.taxonomies) };
}

/* ------------------------------------------------------------------ */
/* NPI Registry API (https://npiregistry.cms.hhs.gov/api/?version=2.1)  */
/* ------------------------------------------------------------------ */

interface ApiAddress {
  address_1?: string;
  address_2?: string;
  address_purpose?: string;
  city?: string;
  state?: string;
  postal_code?: string;
  country_code?: string;
  telephone_number?: string;
  fax_number?: string;
}
export interface ApiResult {
  number: string | number;
  enumeration_type: 'NPI-1' | 'NPI-2' | string;
  basic: Record<string, string | undefined>;
  addresses?: ApiAddress[];
  practiceLocations?: ApiAddress[];
  taxonomies?: { code?: string; desc?: string; primary?: boolean; license?: string; state?: string }[];
}

const apiLocation = (a: ApiAddress): Location => ({
  address1: titleCase(clean(a.address_1)),
  address2: titleCase(clean(a.address_2)),
  city: titleCase(clean(a.city)),
  state: clean(a.state),
  postalCode: formatZip(a.postal_code),
  phone: formatPhone(a.telephone_number),
});

export function providerFromApi(r: ApiResult): ProviderData | null {
  const b = r.basic ?? {};
  const enumeratedAt = parseDate(b.enumeration_date);
  const npi = clean(r.number);
  if (!npi || !enumeratedAt) return null;
  const loc = r.addresses?.find((a) => a.address_purpose === 'LOCATION') ?? r.addresses?.[0];
  const official = [b.authorized_official_first_name, b.authorized_official_last_name].map(clean).filter(Boolean).join(' ');
  return finish({
    npi,
    entityType: r.enumeration_type === 'NPI-2' ? 2 : 1,
    organizationName: clean(b.organization_name),
    firstName: clean(b.first_name),
    lastName: clean(b.last_name),
    credential: clean(b.credential),
    taxonomies: (r.taxonomies ?? [])
      .filter((t) => clean(t.code))
      .map((t) => ({ code: clean(t.code)!, label: taxonomy(t.code)?.label ?? clean(t.desc), primary: !!t.primary, license: clean(t.license), state: clean(t.state) })),
    ...(loc ? apiLocation(loc) : { address1: null, address2: null, city: null, state: null, postalCode: null, phone: null }),
    fax: formatPhone(loc?.fax_number),
    otherLocations: (r.practiceLocations ?? []).map(apiLocation),
    officialName: official || null,
    officialTitle: clean(b.authorized_official_title_or_position),
    officialPhone: formatPhone(b.authorized_official_telephone_number),
    enumeratedAt,
    lastUpdatedAt: parseDate(b.last_updated),
    // The API only returns active NPIs.
    deactivatedAt: null,
  });
}

/* ------------------------------------------------------------------ */
/* Weekly NPPES dissemination file (npidata_pfile_*.csv, 330 columns)  */
/* ------------------------------------------------------------------ */

export type CsvRecord = Record<string, string>;

export function providerFromCsv(row: CsvRecord, otherLocations: Location[] = []): ProviderData | null {
  const npi = clean(row['NPI']);
  const enumeratedAt = parseDate(row['Provider Enumeration Date']);
  const entity = clean(row['Entity Type Code']);
  // Deactivated NPIs keep only NPI + deactivation date in the file.
  if (!npi || !enumeratedAt || (entity !== '1' && entity !== '2')) return null;
  const country = clean(row['Provider Business Practice Location Address Country Code (If outside U.S.)']);

  const taxonomies: TaxonomyEntry[] = [];
  for (let i = 1; i <= 15; i++) {
    const code = clean(row[`Healthcare Provider Taxonomy Code_${i}`]);
    if (!code) continue;
    taxonomies.push({
      code,
      label: taxonomy(code)?.label ?? null,
      primary: clean(row[`Healthcare Provider Primary Taxonomy Switch_${i}`]) === 'Y',
      license: clean(row[`Provider License Number_${i}`]),
      state: clean(row[`Provider License Number State Code_${i}`]),
    });
  }
  const official = [row['Authorized Official First Name'], row['Authorized Official Last Name']].map(clean).filter(Boolean).join(' ');

  return finish({
    npi,
    entityType: +entity,
    organizationName: clean(row['Provider Organization Name (Legal Business Name)']),
    firstName: clean(row['Provider First Name']),
    lastName: clean(row['Provider Last Name (Legal Name)']),
    credential: clean(row['Provider Credential Text']),
    taxonomies,
    address1: titleCase(clean(row['Provider First Line Business Practice Location Address'])),
    address2: titleCase(clean(row['Provider Second Line Business Practice Location Address'])),
    city: clean(row['Provider Business Practice Location Address City Name']),
    // Foreign addresses carry a country code instead of a US state.
    state: country && country !== 'US' ? null : clean(row['Provider Business Practice Location Address State Name']),
    postalCode: formatZip(row['Provider Business Practice Location Address Postal Code']),
    phone: formatPhone(row['Provider Business Practice Location Address Telephone Number']),
    fax: formatPhone(row['Provider Business Practice Location Address Fax Number']),
    otherLocations,
    officialName: official || null,
    officialTitle: clean(row['Authorized Official Title or Position']),
    officialPhone: formatPhone(row['Authorized Official Telephone Number']),
    enumeratedAt,
    lastUpdatedAt: parseDate(row['Last Update Date']),
    deactivatedAt: parseDate(row['NPI Deactivation Date']) && !parseDate(row['NPI Reactivation Date']) ? parseDate(row['NPI Deactivation Date']) : null,
  });
}

/** A row of pl_pfile_*.csv (secondary practice locations). */
export function locationFromCsv(row: CsvRecord): { npi: string; location: Location } | null {
  const npi = clean(row['NPI']);
  if (!npi) return null;
  const col = (prefix: string) => row[Object.keys(row).find((k) => k.replace(/\s+/g, ' ').startsWith(prefix)) ?? ''];
  return {
    npi,
    location: {
      address1: titleCase(clean(col('Provider Secondary Practice Location Address- Address Line 1'))),
      address2: titleCase(clean(col('Provider Secondary Practice Location Address- Address Line 2'))),
      city: titleCase(clean(col('Provider Secondary Practice Location Address - City Name'))),
      state: clean(col('Provider Secondary Practice Location Address - State Name')),
      postalCode: formatZip(col('Provider Secondary Practice Location Address - Postal Code')),
      phone: formatPhone(col('Provider Secondary Practice Location Address - Telephone Number')),
    },
  };
}

/* ------------------------------------------------------------------ */
/* CSV export                                                         */
/* ------------------------------------------------------------------ */

/** Quotes a CSV cell and defuses spreadsheet formulas (=, +, -, @ at the start). */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  // Numbers (e.g. negative longitudes) are safe; text starting with a formula character is not.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
