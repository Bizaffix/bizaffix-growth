import { LeadPriority } from '@bizaffix/shared';

/**
 * Deterministic lead scoring (0-100). Transparent on purpose: every point has a reason
 * the sales team can read. The LLM may add context, but never replaces these numbers.
 */

export interface QualificationInput {
  industry: string | null;
  country: string | null;
  hasWebsite: boolean;
  /** No website on record, but the source (OpenStreetMap) often omits them, so it may well have one. */
  websiteUnknown?: boolean;
  auditScore: number | null;
  hasBusinessEmail: boolean;
  hasPhone: boolean;
  placeRating: number | null;
  placeReviewCount: number | null;
  likelyNeedsCount: number;
  estimatedSize: string | null;
  existingCustomer: boolean;
}

export interface QualificationConfig {
  targetIndustries: string[];
  targetCountries: string[];
}

export interface QualificationResult {
  score: number;
  priority: LeadPriority;
  reasons: string[];
  breakdown: Record<string, number>;
}

/** Google Maps categories are specific ("Dentist"); map them to the broad target industries. */
const INDUSTRY_SYNONYMS: Record<string, string[]> = {
  healthcare: ['health', 'medical', 'clinic', 'dentist', 'dental', 'doctor', 'hospital', 'pharmacy', 'physio', 'chiropract', 'optician', 'veterinar'],
  'real estate': ['realty', 'realtor', 'estate agent', 'property', 'real estate agency'],
  education: ['school', 'academy', 'college', 'university', 'tutor', 'training'],
  legal: ['lawyer', 'law firm', 'attorney', 'solicitor', 'notary'],
  finance: ['accountant', 'accounting', 'bank', 'insurance', 'financial', 'tax'],
  hospitality: ['hotel', 'restaurant', 'cafe', 'resort', 'bar'],
  construction: ['contractor', 'builder', 'roofing', 'plumber', 'electrician'],
  ecommerce: ['online store', 'e-commerce', 'shop'],
  retail: ['store', 'boutique', 'shop'],
};

export function defaultQualificationConfig(): QualificationConfig {
  const list = (v: string | undefined, d: string) =>
    (v ?? d).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return {
    targetIndustries: list(process.env.TARGET_INDUSTRIES, 'healthcare,real estate,education,legal,finance,ecommerce,retail,hospitality,construction,logistics,saas,startup'),
    targetCountries: list(process.env.TARGET_COUNTRIES, 'usa,united states,us,uk,united kingdom,gb,uae,united arab emirates,canada,australia,saudi arabia'),
  };
}

export function scoreLead(i: QualificationInput, cfg: QualificationConfig): QualificationResult {
  const breakdown: Record<string, number> = {};
  const reasons: string[] = [];
  const add = (key: string, pts: number, reason: string) => {
    breakdown[key] = pts;
    if (pts !== 0) reasons.push(`${pts > 0 ? '+' : ''}${pts} ${reason}`);
  };

  const industry = i.industry?.toLowerCase() ?? '';
  if (!industry) add('industry', 5, 'industry unknown');
  else if (cfg.targetIndustries.some((t) => industry.includes(t) || (INDUSTRY_SYNONYMS[t] ?? []).some((syn) => industry.includes(syn)))) add('industry', 20, `target industry (${i.industry})`);
  else add('industry', 8, `non-target industry (${i.industry})`);

  const country = i.country?.toLowerCase() ?? '';
  if (!country) add('location', 5, 'location unknown');
  else if (cfg.targetCountries.includes(country)) add('location', 15, `target market (${i.country})`);
  else add('location', 7, `outside main target markets (${i.country})`);

  // Website opportunity: weaker websites = more need for Bizaffix services.
  if (!i.hasWebsite && i.websiteUnknown) add('website', 10, 'website not listed on the map — check whether they have one');
  else if (!i.hasWebsite) add('website', 25, 'no website — strong need for web presence');
  else if (i.auditScore == null) add('website', 10, 'website not audited yet');
  else if (i.auditScore < 50) add('website', 25, `website scores ${i.auditScore}/100 — major improvement needed`);
  else if (i.auditScore < 70) add('website', 18, `website scores ${i.auditScore}/100 — clear improvement potential`);
  else if (i.auditScore < 85) add('website', 10, `website scores ${i.auditScore}/100 — some improvements possible`);
  else add('website', 4, `website already strong (${i.auditScore}/100)`);

  const reach = (i.hasBusinessEmail ? 8 : 0) + (i.hasPhone ? 7 : 0);
  add('contactability', reach, reach ? 'public business contact available' : 'no public business contact found');

  // Activity signals from Google Maps: an active business with reviews can afford services.
  if (i.placeReviewCount != null) {
    const pts = i.placeReviewCount >= 100 ? 10 : i.placeReviewCount >= 20 ? 7 : i.placeReviewCount >= 5 ? 4 : 1;
    add('activity', pts, `${i.placeReviewCount} Google reviews${i.placeRating ? ` (${i.placeRating}★)` : ''}`);
  }

  if (i.likelyNeedsCount > 0) add('needs', Math.min(10, i.likelyNeedsCount * 3), `${i.likelyNeedsCount} matching service need(s) from research`);

  if (i.estimatedSize) {
    const s = i.estimatedSize.toLowerCase();
    const pts = /enterprise|large|500|1000/.test(s) ? 5 : /medium|mid|50|100|200/.test(s) ? 5 : /small|1-10|micro/.test(s) ? 2 : 3;
    add('size', pts, `estimated size: ${i.estimatedSize}`);
  }

  if (i.existingCustomer) add('relationship', -20, 'already a won customer');

  const score = Math.max(0, Math.min(100, Object.values(breakdown).reduce((a, b) => a + b, 0)));
  const priority: LeadPriority = score >= 65 ? 'HIGH' : score >= 40 ? 'MEDIUM' : 'LOW';
  return { score, priority, reasons, breakdown };
}
