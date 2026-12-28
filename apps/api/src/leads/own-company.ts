import { domainOf } from '../common/url';

/** Mailbox providers: an address there says nothing about whose company it is. */
const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|aol|proton|protonmail|gmx|mail|zoho|yandex|rediffmail|btinternet|sky|emirates|eim)\./i;

/** Legal forms that are not part of the name people use: "Bizaffix LLC" is "Bizaffix". */
const LEGAL_FORM = /\b(llc|l\.l\.c|inc|incorporated|ltd|limited|pvt|private|corp|corporation|co|company|gmbh|plc|smc|llp)\b/g;

/** Second-level labels that belong to the suffix, as in "example.co.uk" or "example.com.pk". */
const SUFFIX_SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu']);

/** "Bizaffix (Pvt.) Ltd" -> "bizaffix". */
export function nameKey(name: string): string {
  return name.toLowerCase().replace(LEGAL_FORM, '').replace(/[^\p{L}\p{N}]/gu, '');
}

/** The part of a domain a company picks: "app.bizaffix.com" and "bizaffix.com.pk" -> "bizaffix". */
export function domainLabel(domain: string): string {
  const labels = domain.toLowerCase().split('.').filter(Boolean);
  if (labels.length < 2) return labels[0] ?? '';
  const last = labels[labels.length - 1];
  const second = labels[labels.length - 2];
  const suffixLength = labels.length > 2 && last.length === 2 && SUFFIX_SECOND_LEVEL.has(second) ? 2 : 1;
  return labels[labels.length - 1 - suffixLength];
}

/** The domain of a work email address, or null for a mailbox provider such as Gmail. */
export function workEmailDomain(email: string): string | null {
  const domain = email.split('@')[1]?.trim().toLowerCase();
  return domain && !FREE_MAIL.test(domain) ? domain : null;
}

export type OwnCompany = {
  /** The organization's name in the app. */
  name: string;
  /** Domains known to be the organization's own: its admins' work email domains and OWN_COMPANY_DOMAINS. */
  domains: string[];
};

/**
 * True when a lead's company is the organization using the app, which must never be its own lead.
 * It is the same company when its website is on one of the organization's domains, when the website's
 * name is the organization's name ("bizaffix.com" for "Bizaffix"), or when the names are the same.
 */
export function isOwnCompany(own: OwnCompany, company: { name: string; website?: string | null }): boolean {
  const ownName = nameKey(own.name);
  // Very short names ("AB") match too much to decide anything.
  const named = ownName.length >= 3;
  const domain = company.website ? domainOf(company.website) : null;
  if (domain) {
    if (own.domains.some((d) => domain === d || domain.endsWith(`.${d}`))) return true;
    if (named && domainLabel(domain) === ownName) return true;
  }
  return named && nameKey(company.name) === ownName;
}

/** OWN_COMPANY_DOMAINS: more domains of the organization, e.g. "bizaffix.com, getbizaffix.com". */
export function ownDomainsFromEnv(value = process.env.OWN_COMPANY_DOMAINS): string[] {
  return (value ?? '')
    .split(/[,\s]+/)
    .map((d) => domainOf(d))
    .filter((d): d is string => !!d && d.includes('.'));
}
