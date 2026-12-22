import { createHash } from 'node:crypto';
import { z } from 'zod';

/** Pure helpers for website tracking: payload rules, user-agent and traffic-source classification, CSV. */

export const EVENT_TYPES = ['pageview', 'click', 'page_leave', 'form_submit', 'conversion', 'js_error', 'api_error', 'not_found', 'perf', 'ping'] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const ERROR_TYPES = ['js_error', 'api_error', 'not_found'] as const;

export const SESSION_GAP_MS = 30 * 60_000;
export const LIVE_WINDOW_MS = 5 * 60_000;

const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).optional();
const num = (max: number) => z.number().finite().min(0).max(max);

/**
 * Only these keys are kept from an event's details; anything else the browser sends is dropped,
 * so a tracker bug cannot leak form contents into the database.
 */
const DataSchema = z
  .object({
    title: optText(200),
    ref: optText(200), // referrer host (pageview) or full referrer URL without query (not_found)
    utm_source: optText(100),
    utm_medium: optText(100),
    utm_campaign: optText(150),
    utm_term: optText(150),
    utm_content: optText(150),
    click_id: z.enum(['gclid', 'fbclid', 'msclkid', 'ttclid', 'li_fat_id']).optional(),
    label: optText(80),
    href: optText(300),
    el: optText(80),
    ms: num(6 * 3_600_000).optional(),
    scroll: num(100).optional(),
    message: optText(300),
    source: optText(300),
    line: num(10_000_000).optional(),
    stack: optText(1000),
    method: optText(10),
    url: optText(300),
    status: num(999).optional(),
    ttfb: num(600_000).optional(),
    dom: num(600_000).optional(),
    load: num(600_000).optional(),
    lcp: num(600_000).optional(),
    params: z.record(text(40), z.union([text(100), z.number().finite(), z.boolean()])).optional(),
  })
  .strip();

const EventSchema = z
  .object({
    t: z.enum(EVENT_TYPES),
    ts: z.number().finite(),
    p: text(300).min(1),
    n: optText(80),
    d: DataSchema.optional(),
  })
  .strip();

export const TrackSchema = z
  .object({
    ip: optText(64),
    ua: text(400).default(''),
    host: optText(200),
    sid: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
    vid: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
    events: z.array(EventSchema).min(1).max(50),
  })
  .strip();
export type TrackBody = z.infer<typeof TrackSchema>;
export type TrackEvent = z.infer<typeof EventSchema>;

/** What the queue carries. The IP address is dropped before this point. */
export interface TrackJob {
  organizationId: string;
  clientId: string;
  visitorId: string | null;
  anonymous: boolean;
  host: string | null;
  device: string;
  browser: string | null;
  os: string | null;
  country: string | null;
  city: string | null;
  receivedAt: number;
  events: TrackEvent[];
}

/* ---------------- Visitor identity without consent ---------------- */

/** A visitor key that changes every day and cannot be turned back into an IP address. */
export function anonymousId(salt: string, ip: string, ua: string, now = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  return 'anon_' + createHash('sha256').update(`${salt}|${day}|${ip}|${ua}`).digest('base64url').slice(0, 32);
}

/* ---------------- User agent ---------------- */

export function parseUserAgent(ua: string): { device: 'mobile' | 'tablet' | 'desktop'; browser: string | null; os: string | null } {
  const has = (re: RegExp) => re.test(ua);
  let os: string | null = null;
  if (has(/Windows/i)) os = 'Windows';
  else if (has(/iPhone|iPad|iPod/i)) os = 'iOS';
  else if (has(/Android/i)) os = 'Android';
  else if (has(/CrOS/)) os = 'ChromeOS';
  else if (has(/Mac OS X|Macintosh/i)) os = 'macOS';
  else if (has(/Linux/i)) os = 'Linux';

  let browser: string | null = null;
  if (has(/Edg(e|A|iOS)?\//)) browser = 'Edge';
  else if (has(/OPR\/|Opera/)) browser = 'Opera';
  else if (has(/SamsungBrowser\//)) browser = 'Samsung Internet';
  else if (has(/Firefox\/|FxiOS\//)) browser = 'Firefox';
  else if (has(/Chrome\/|CriOS\//)) browser = 'Chrome';
  else if (has(/Safari\//)) browser = 'Safari';

  let device: 'mobile' | 'tablet' | 'desktop' = 'desktop';
  if (has(/iPad|Tablet|PlayBook|Silk/i) || (has(/Android/i) && !has(/Mobile/i))) device = 'tablet';
  else if (has(/Mobi|iPhone|iPod|Android/i)) device = 'mobile';
  return { device, browser, os };
}

/* ---------------- Traffic source ---------------- */

export type Source = 'search' | 'social' | 'ads' | 'email' | 'campaign' | 'referral' | 'direct';

const SEARCH = /(^|\.)(google|bing|yahoo|duckduckgo|yandex|baidu|ecosia|brave|startpage|qwant)\./i;
const SOCIAL = /(^|\.)(facebook|fb|instagram|linkedin|lnkd|twitter|x|t|youtube|youtu|tiktok|pinterest|reddit|whatsapp|wa|telegram|threads|snapchat)\.(com|co|me|be|in|net|org)$/i;
const PAID = /^(cpc|ppc|paid|paidsocial|paid_social|paid-social|display|cpm|ads?|affiliate)$/i;

export function classifySource(input: { referrerHost?: string | null; utmSource?: string | null; utmMedium?: string | null; clickId?: string | null; siteHost?: string | null }): Source {
  const medium = input.utmMedium?.trim() ?? '';
  if (input.clickId || PAID.test(medium)) return 'ads';
  if (/^e-?mail|newsletter$/i.test(medium)) return 'email';
  if (/social/i.test(medium)) return 'social';
  if (/^organic$/i.test(medium)) return 'search';
  if (input.utmSource) return 'campaign';
  const ref = input.referrerHost?.toLowerCase().replace(/^www\./, '') ?? '';
  const own = input.siteHost?.toLowerCase().replace(/^www\./, '') ?? '';
  if (!ref || (own && ref === own)) return 'direct';
  if (SEARCH.test(ref)) return 'search';
  if (SOCIAL.test(ref)) return 'social';
  return 'referral';
}

/* ---------------- Session maths ---------------- */

/** Browser clocks can be wrong; an event time far from when we received it is replaced by the receive time. */
export function eventTime(ts: number, receivedAt: number): Date {
  return new Date(Math.abs(ts - receivedAt) > 24 * 3_600_000 ? receivedAt : ts);
}

export interface SessionTotals {
  startedAt: Date;
  lastSeenAt: Date;
  exitPath: string;
  pageviewCount: number;
}

/** Folds a batch of events into a session's running totals. */
export function applyEvents(current: SessionTotals, events: { type: EventType; path: string; ts: Date }[]): SessionTotals & { durationMs: number } {
  let { startedAt, lastSeenAt, exitPath, pageviewCount } = current;
  for (const e of [...events].sort((a, b) => a.ts.getTime() - b.ts.getTime())) {
    if (e.ts < startedAt) startedAt = e.ts;
    if (e.ts >= lastSeenAt) {
      lastSeenAt = e.ts;
      if (e.type === 'pageview' || e.type === 'not_found') exitPath = e.path;
    }
    if (e.type === 'pageview') pageviewCount += 1;
  }
  return { startedAt, lastSeenAt, exitPath, pageviewCount, durationMs: Math.min(lastSeenAt.getTime() - startedAt.getTime(), 2_000_000_000) };
}

/* ---------------- CSV ---------------- */

/** Cells that a spreadsheet would run as a formula are prefixed so they stay text. */
export function csvCell(value: unknown): string {
  if (value == null) return '';
  let s = value instanceof Date ? value.toISOString() : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[=+\-@\t\r]/.test(s) && typeof value !== 'number') s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: Record<string, unknown>[], columns?: string[]): string {
  const cols = columns ?? (rows[0] ? Object.keys(rows[0]) : []);
  return [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n') + '\r\n';
}
