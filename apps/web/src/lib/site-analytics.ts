/** Types and wording for Site Analytics: the website's own visitor tracking (API: /tracking/*). */

export interface Filters {
  from: string;
  to: string;
  country: string;
  device: string;
  browser: string;
  path: string;
}

type Group = { name: string | null; sessions: number; visitors: number };

export interface SiteReport {
  range: { from: string; to: string; tz: string };
  totals: { sessions: number; visitors: number; newVisitors: number; returningVisitors: number; bounces: number; bounceRate: number; avgDurationMs: number; pageviews: number };
  daily: { date: string; sessions: number; visitors: number; pageviews: number }[];
  pages: { path: string; views: number; sessions: number; entries: number; exits: number; avgTimeMs: number | null; avgScroll: number | null; avgLoadMs: number | null; avgLcpMs: number | null }[];
  clicks: { label: string; href: string | null; clicks: number; sessions: number }[];
  sources: { source: string; referrer: string | null; sessions: number; bounces: number }[];
  campaigns: { source: string; medium: string | null; campaign: string | null; sessions: number; bounces: number }[];
  countries: Group[];
  cities: { country: string | null; city: string | null; sessions: number; visitors: number }[];
  devices: Group[];
  browsers: Group[];
  systems: Group[];
  conversions: { type: string; name: string; count: number; sessions: number }[];
  options: { countries: string[]; browsers: string[]; paths: string[] };
}

export interface LiveReport {
  count: number;
  sessions: { id: string; exitPath: string; country: string | null; city: string | null; device: string; source: string; lastSeenAt: string }[];
}

export interface SiteError {
  id: string;
  time: string;
  type: 'js_error' | 'api_error' | 'not_found';
  message: string;
  page: string;
  source: string | null;
  line: number | null;
  stack: string | null;
  browser: string | null;
  os: string | null;
  device: string;
  country: string | null;
  sessionId: string;
}

export interface SiteSession {
  id: string;
  visitorId: string | null;
  anonymous: boolean;
  startedAt: string;
  lastSeenAt: string;
  landingPath: string;
  exitPath: string;
  referrerHost: string | null;
  source: string;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmTerm: string | null;
  utmContent: string | null;
  country: string | null;
  city: string | null;
  device: string;
  browser: string | null;
  os: string | null;
  isReturning: boolean;
  pageviewCount: number;
  durationMs: number;
}

/** Everything one visitor did in the period (API: /tracking/visitors). */
export interface SiteVisitor {
  /** Opaque id; the first characters are shown so visitors can be told apart. */
  id: string;
  anonymous: boolean;
  isReturning: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  visits: number;
  pageviews: number;
  durationMs: number;
  country: string | null;
  city: string | null;
  device: string;
  browser: string | null;
  os: string | null;
  source: string;
  referrerHost: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  landingPath: string;
  exitPath: string;
  clicks: number;
  formSubmits: number;
  conversions: number;
  errors: number;
  pages: string[];
  conversionNames: string[];
  /** Newest first, at most 20. */
  sessions: Pick<SiteSession, 'id' | 'startedAt' | 'landingPath' | 'exitPath' | 'pageviewCount' | 'durationMs' | 'source' | 'referrerHost' | 'utmSource' | 'utmCampaign'>[];
}

export interface SiteEvent {
  id: string;
  type: string;
  name: string | null;
  path: string;
  ts: string;
  data: Record<string, unknown> | null;
}

export const SOURCE_LABELS: Record<string, string> = {
  search: 'Search engines',
  social: 'Social media',
  ads: 'Paid ads',
  email: 'Email',
  campaign: 'Campaign links',
  referral: 'Other websites',
  direct: 'Direct',
};

/** Plain names for the conversions the website reports (public/embeds/analytics.js there). */
export const ACTION_LABELS: Record<string, string> = {
  generate_lead: 'Compass leads',
  contact_form_submit: 'Contact form messages',
  job_application_submit: 'Job applications',
  book_call_click: 'Book a call clicks',
  contact_cta_click: 'Contact button clicks',
  contact_click: 'Email or phone clicks',
};

export const ERROR_LABELS: Record<SiteError['type'], string> = { js_error: 'Script error', api_error: 'Failed request', not_found: 'Page not found' };

let regions: Intl.DisplayNames | null = null;
export function countryName(code: string | null): string {
  if (!code) return 'Unknown';
  try {
    regions ??= new Intl.DisplayNames(['en'], { type: 'region' });
    return regions.of(code) ?? code;
  } catch {
    return code;
  }
}

export const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

export function duration(ms: number | null | undefined): string {
  if (ms == null) return '–';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export const seconds = (ms: number | null | undefined) => (ms == null ? '–' : `${(ms / 1000).toFixed(1)}s`);

export const cap = (s: string | null | undefined) => (s ? s[0].toUpperCase() + s.slice(1) : 'Unknown');

/** Where a visit came from, in words. */
export function sourceText(s: Pick<SiteSession, 'source' | 'referrerHost' | 'utmSource' | 'utmCampaign'>): string {
  const label = SOURCE_LABELS[s.source] ?? s.source;
  const detail = s.utmSource ? [s.utmSource, s.utmCampaign].filter(Boolean).join(' / ') : s.referrerHost;
  return detail ? `${label} (${detail})` : label;
}

/** One line of a visit's journey. */
export function describeEvent(e: SiteEvent): { title: string; detail?: string; tone: 'page' | 'action' | 'goal' | 'error' | 'quiet' } {
  const d = e.data ?? {};
  const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');
  const num = (k: string) => (typeof d[k] === 'number' ? (d[k] as number) : null);
  switch (e.type) {
    case 'pageview':
      return { title: `Opened ${e.path}`, detail: str('title') || undefined, tone: 'page' };
    case 'click':
      return { title: `Clicked "${str('label') || 'unnamed element'}"`, detail: str('href') ? `Goes to ${str('href')}` : undefined, tone: 'action' };
    case 'page_leave':
      return { title: `Left or hid ${e.path}`, detail: `${duration(num('ms'))} on the page, scrolled ${num('scroll') ?? 0}% of it`, tone: 'quiet' };
    case 'form_submit':
      return { title: `Pressed submit on form "${e.name ?? 'form'}"`, tone: 'action' };
    case 'conversion':
      return { title: ACTION_LABELS[e.name ?? ''] ?? e.name ?? 'Conversion', detail: 'Conversion', tone: 'goal' };
    case 'js_error':
      return { title: `Script error: ${str('message')}`, detail: [str('source'), num('line') ? `line ${num('line')}` : ''].filter(Boolean).join(', ') || undefined, tone: 'error' };
    case 'api_error':
      return { title: `Failed request: ${str('method') || 'GET'} ${str('url')}`, detail: num('status') ? `HTTP ${num('status')}` : 'No response', tone: 'error' };
    case 'not_found':
      return { title: `Page not found: ${e.path}`, detail: str('ref') ? `Linked from ${str('ref')}` : undefined, tone: 'error' };
    case 'perf':
      return { title: `Page loaded in ${seconds(num('load'))}`, detail: num('lcp') != null ? `Main content visible after ${seconds(num('lcp'))}` : undefined, tone: 'quiet' };
    default:
      return { title: e.type, tone: 'quiet' };
  }
}
