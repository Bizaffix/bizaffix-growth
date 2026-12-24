import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { isIP } from 'node:net';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { applyEvents, classifySource, ERROR_TYPES, eventTime, LIVE_WINDOW_MS, SESSION_GAP_MS, toCsv, type EventType, type TrackJob } from './tracking.logic';

export const TRACKING_QUEUE = 'tracking';
const RETENTION_DAYS = 396; // 13 months

/* ---------------- Filters shared by every report ---------------- */

const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const FilterSchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  tz: z.string().max(60).refine(validZone, 'Unknown time zone').default('UTC'),
  country: z.string().trim().max(60).optional(),
  device: z.enum(['mobile', 'tablet', 'desktop']).optional(),
  browser: z.string().trim().max(60).optional(),
  path: z.string().trim().max(300).optional(),
});
export type Filters = z.infer<typeof FilterSchema>;

export const DATASETS = ['pages', 'clicks', 'sources', 'campaigns', 'countries', 'cities', 'devices', 'browsers', 'systems', 'conversions', 'errors', 'sessions', 'visitors', 'events'] as const;
export type Dataset = (typeof DATASETS)[number];

/** How far a time zone is ahead of UTC at a given moment, in milliseconds. */
export function zoneOffsetMs(at: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(at);
  const v = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute'), v('second')) - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant a calendar day starts in a time zone. */
export function dayStart(day: string, tz: string): Date {
  const utcMidnight = new Date(`${day}T00:00:00Z`);
  const guess = new Date(utcMidnight.getTime() - zoneOffsetMs(utcMidnight, tz));
  return new Date(utcMidnight.getTime() - zoneOffsetMs(guess, tz));
}

const addDays = (day: string, n: number) => new Date(new Date(`${day}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

/** Resolves the requested period: last 7 days by default, at most 400 days. */
export function resolveRange(f: Filters, now = new Date()) {
  const today = new Date(now.getTime() + zoneOffsetMs(now, f.tz)).toISOString().slice(0, 10);
  let to = f.to ?? today;
  let from = f.from ?? addDays(to, -6);
  if (from > to) [from, to] = [to, from];
  if (addDays(from, 400) < to) from = addDays(to, -400);
  return { from, to, start: dayStart(from, f.tz), end: dayStart(addDays(to, 1), f.tz) };
}

/** Timestamps are stored as UTC without a zone; sending them as text avoids any session time-zone conversion. */
const ts = (d: Date) => Prisma.sql`${d.toISOString().replace('Z', '')}::timestamp`;

interface Scope {
  org: string;
  f: Filters;
  from: string;
  to: string;
  start: Date;
  end: Date;
}

interface VisitorRow {
  id: string;
  anonymous: boolean;
  isReturning: boolean;
  firstSeenAt: Date;
  lastSeenAt: Date;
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
  sessionIds: string[];
  clicks: number;
  formSubmits: number;
  conversions: number;
  errors: number;
  pages: string[];
  conversionNames: string[];
}

@Injectable()
export class TrackingService {
  private readonly log = new Logger(TrackingService.name);
  private geo: { get(ip: string): unknown } | null | undefined;

  constructor(private readonly prisma: PrismaService) {}

  /* ---------------- Location ---------------- */

  /** Approximate country and city for an IP address. The address itself is never stored. */
  async locate(ip: string | undefined): Promise<{ country: string | null; city: string | null }> {
    const none = { country: null, city: null };
    if (!ip || !isIP(ip)) return none;
    if (this.geo === undefined) {
      const file = process.env.GEOIP_DB_PATH;
      if (!file || !existsSync(file)) {
        this.log.warn('GEOIP_DB_PATH is not set or the file is missing: visitor country and city will be empty.');
        this.geo = null;
      } else {
        try {
          this.geo = await (await import('maxmind')).open(file);
        } catch (e) {
          this.log.error(`Could not open the GeoIP database: ${(e as Error).message}`);
          this.geo = null;
        }
      }
    }
    if (!this.geo) return none;
    try {
      const hit = this.geo.get(ip) as { country?: { iso_code?: string }; city?: { names?: { en?: string } } } | null;
      return { country: hit?.country?.iso_code ?? null, city: hit?.city?.names?.en ?? null };
    } catch {
      return none;
    }
  }

  /* ---------------- Ingest ---------------- */

  async ingest(job: TrackJob) {
    const events = job.events
      .map((e) => ({ type: e.t as EventType, name: e.n ?? null, path: e.p, ts: eventTime(e.ts, job.receivedAt), data: e.d ?? null }))
      .sort((a, b) => a.ts.getTime() - b.ts.getTime());
    const first = events[0];
    const org = job.organizationId;

    let session = await this.prisma.webSession.findFirst({
      where: { organizationId: org, clientId: job.clientId, lastSeenAt: { gte: new Date(first.ts.getTime() - SESSION_GAP_MS) } },
      orderBy: { lastSeenAt: 'desc' },
    });

    if (!session) {
      if (events.every((e) => e.type === 'ping')) return;
      const landing = events.find((e) => e.type === 'pageview') ?? first;
      const d = landing.data ?? {};
      const isReturning = job.visitorId ? !!(await this.prisma.webSession.findFirst({ where: { organizationId: org, visitorId: job.visitorId }, select: { id: true } })) : false;
      session = await this.prisma.webSession.create({
        data: {
          organizationId: org,
          clientId: job.clientId,
          visitorId: job.visitorId,
          anonymous: job.anonymous,
          startedAt: first.ts,
          lastSeenAt: first.ts,
          landingPath: landing.path,
          exitPath: landing.path,
          referrerHost: landing.type === 'pageview' ? d.ref || null : null,
          source: classifySource({ referrerHost: landing.type === 'pageview' ? d.ref : null, utmSource: d.utm_source, utmMedium: d.utm_medium, clickId: d.click_id, siteHost: job.host }),
          utmSource: d.utm_source || null,
          utmMedium: d.utm_medium || null,
          utmCampaign: d.utm_campaign || null,
          utmTerm: d.utm_term || null,
          utmContent: d.utm_content || null,
          country: job.country,
          city: job.city,
          device: job.device,
          browser: job.browser,
          os: job.os,
          isReturning,
        },
      });
    }

    const totals = applyEvents(session, events);
    const rows = events.filter((e) => e.type !== 'ping');
    await this.prisma.$transaction([
      this.prisma.webSession.update({ where: { id: session.id }, data: totals }),
      this.prisma.webEvent.createMany({
        data: rows.map((e) => ({ organizationId: org, sessionId: session.id, type: e.type, name: e.name, path: e.path, ts: e.ts, data: (e.data as Prisma.InputJsonValue | null) ?? Prisma.JsonNull })),
      }),
    ]);
  }

  /** Deletes visits older than 13 months (their events go with them). */
  async cleanup() {
    const { count } = await this.prisma.webSession.deleteMany({ where: { lastSeenAt: { lt: new Date(Date.now() - RETENTION_DAYS * 86_400_000) } } });
    if (count) this.log.log(`Removed ${count} website visits older than 13 months`);
  }

  /* ---------------- SQL building blocks ---------------- */

  private scope(org: string, f: Filters): Scope {
    return { org, f, ...resolveRange(f) };
  }

  /** Conditions on the session row `s` (without the date range). */
  private sessionWhere({ org, f }: Scope, withPath = true) {
    return Prisma.sql`s."organizationId" = ${org}
      ${f.country ? Prisma.sql`AND s.country = ${f.country}` : Prisma.empty}
      ${f.device ? Prisma.sql`AND s.device = ${f.device}` : Prisma.empty}
      ${f.browser ? Prisma.sql`AND s.browser = ${f.browser}` : Prisma.empty}
      ${withPath && f.path ? Prisma.sql`AND EXISTS (SELECT 1 FROM "WebEvent" x WHERE x."sessionId" = s.id AND x.type = 'pageview' AND x.path = ${f.path})` : Prisma.empty}`;
  }

  /** Sessions that started in the period. */
  private sessions(sc: Scope) {
    return Prisma.sql`"WebSession" s WHERE ${this.sessionWhere(sc)} AND s."startedAt" >= ${ts(sc.start)} AND s."startedAt" < ${ts(sc.end)}`;
  }

  /** Events that happened in the period, joined to their session. */
  private events(sc: Scope, types: readonly string[]) {
    return Prisma.sql`"WebEvent" e JOIN "WebSession" s ON s.id = e."sessionId"
      WHERE e."organizationId" = ${sc.org} AND ${this.sessionWhere(sc, false)}
      AND e.type IN (${Prisma.join(types)}) AND e.ts >= ${ts(sc.start)} AND e.ts < ${ts(sc.end)}
      ${sc.f.path ? Prisma.sql`AND e.path = ${sc.f.path}` : Prisma.empty}`;
  }

  private q<T>(sql: Prisma.Sql) {
    return this.prisma.$queryRaw<T[]>(sql);
  }

  /* ---------------- Datasets ---------------- */

  private async totals(sc: Scope) {
    const [s] = await this.q<{ sessions: number; visitors: number; newVisitors: number; returningVisitors: number; bounces: number; avgDurationMs: number }>(Prisma.sql`
      SELECT count(*)::int AS sessions,
        count(DISTINCT coalesce(s."visitorId", s."clientId"))::int AS visitors,
        count(DISTINCT s."visitorId") FILTER (WHERE NOT s."isReturning" AND NOT s.anonymous)::int AS "newVisitors",
        count(DISTINCT s."visitorId") FILTER (WHERE s."isReturning")::int AS "returningVisitors",
        count(*) FILTER (WHERE s."pageviewCount" <= 1)::int AS bounces,
        coalesce(avg(s."durationMs"), 0)::float AS "avgDurationMs"
      FROM ${this.sessions(sc)}`);
    const [p] = await this.q<{ pageviews: number }>(Prisma.sql`SELECT count(*)::int AS pageviews FROM ${this.events(sc, ['pageview'])}`);
    return { ...s, pageviews: p.pageviews, bounceRate: s.sessions ? s.bounces / s.sessions : 0 };
  }

  private async daily(sc: Scope) {
    const day = (col: Prisma.Sql) => Prisma.sql`to_char((${col} AT TIME ZONE 'UTC') AT TIME ZONE ${sc.f.tz}, 'YYYY-MM-DD')`;
    const [sess, views] = await Promise.all([
      this.q<{ day: string; sessions: number; visitors: number }>(Prisma.sql`
        SELECT ${day(Prisma.sql`s."startedAt"`)} AS day, count(*)::int AS sessions, count(DISTINCT coalesce(s."visitorId", s."clientId"))::int AS visitors
        FROM ${this.sessions(sc)} GROUP BY 1`),
      this.q<{ day: string; pageviews: number }>(Prisma.sql`SELECT ${day(Prisma.sql`e.ts`)} AS day, count(*)::int AS pageviews FROM ${this.events(sc, ['pageview'])} GROUP BY 1`),
    ]);
    const out: { date: string; sessions: number; visitors: number; pageviews: number }[] = [];
    for (let d = sc.from; d <= sc.to; d = addDays(d, 1)) {
      const s = sess.find((r) => r.day === d);
      out.push({ date: d, sessions: s?.sessions ?? 0, visitors: s?.visitors ?? 0, pageviews: views.find((r) => r.day === d)?.pageviews ?? 0 });
    }
    return out;
  }

  private async pages(sc: Scope) {
    const [rows, entries, exits] = await Promise.all([
      this.q<{ path: string; views: number; sessions: number; avgTimeMs: number | null; avgScroll: number | null; avgLoadMs: number | null; avgLcpMs: number | null }>(Prisma.sql`
        WITH pv AS (
          SELECT e."sessionId", e.path,
            count(*) FILTER (WHERE e.type = 'pageview') AS views,
            sum((e.data->>'ms')::float) FILTER (WHERE e.type = 'page_leave') AS ms,
            max((e.data->>'scroll')::float) FILTER (WHERE e.type = 'page_leave') AS scroll,
            avg((e.data->>'load')::float) FILTER (WHERE e.type = 'perf') AS load,
            avg((e.data->>'lcp')::float) FILTER (WHERE e.type = 'perf') AS lcp
          FROM ${this.events(sc, ['pageview', 'page_leave', 'perf'])}
          GROUP BY 1, 2)
        SELECT path, sum(views)::int AS views, (count(*) FILTER (WHERE views > 0))::int AS sessions,
          (sum(ms) / nullif(sum(views), 0))::float AS "avgTimeMs", avg(scroll)::float AS "avgScroll",
          avg(load)::float AS "avgLoadMs", avg(lcp)::float AS "avgLcpMs"
        FROM pv GROUP BY path HAVING sum(views) > 0 ORDER BY 2 DESC, 1 LIMIT 200`),
      this.q<{ path: string; n: number }>(Prisma.sql`SELECT s."landingPath" AS path, count(*)::int AS n FROM ${this.sessions(sc)} GROUP BY 1`),
      this.q<{ path: string; n: number }>(Prisma.sql`SELECT s."exitPath" AS path, count(*)::int AS n FROM ${this.sessions(sc)} GROUP BY 1`),
    ]);
    return rows.map((r) => ({ ...r, entries: entries.find((e) => e.path === r.path)?.n ?? 0, exits: exits.find((e) => e.path === r.path)?.n ?? 0 }));
  }

  private clicks(sc: Scope) {
    return this.q<{ label: string; href: string | null; clicks: number; sessions: number }>(Prisma.sql`
      SELECT coalesce(nullif(e.data->>'label', ''), '(no text)') AS label, e.data->>'href' AS href, count(*)::int AS clicks, count(DISTINCT e."sessionId")::int AS sessions
      FROM ${this.events(sc, ['click'])} GROUP BY 1, 2 ORDER BY 3 DESC, 1 LIMIT 200`);
  }

  private sources(sc: Scope) {
    return this.q<{ source: string; referrer: string | null; sessions: number; bounces: number }>(Prisma.sql`
      SELECT s.source, s."referrerHost" AS referrer, count(*)::int AS sessions, count(*) FILTER (WHERE s."pageviewCount" <= 1)::int AS bounces
      FROM ${this.sessions(sc)} GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 200`);
  }

  private campaigns(sc: Scope) {
    return this.q<{ source: string; medium: string | null; campaign: string | null; sessions: number; bounces: number }>(Prisma.sql`
      SELECT s."utmSource" AS source, s."utmMedium" AS medium, s."utmCampaign" AS campaign, count(*)::int AS sessions, count(*) FILTER (WHERE s."pageviewCount" <= 1)::int AS bounces
      FROM ${this.sessions(sc)} AND s."utmSource" IS NOT NULL GROUP BY 1, 2, 3 ORDER BY 4 DESC LIMIT 200`);
  }

  /** Sessions and visitors grouped by one session column. */
  private bySession(sc: Scope, column: 'country' | 'device' | 'browser' | 'os') {
    const col = Prisma.raw(`s."${column}"`);
    return this.q<{ name: string | null; sessions: number; visitors: number }>(Prisma.sql`
      SELECT ${col} AS name, count(*)::int AS sessions, count(DISTINCT coalesce(s."visitorId", s."clientId"))::int AS visitors
      FROM ${this.sessions(sc)} GROUP BY 1 ORDER BY 2 DESC LIMIT 250`);
  }

  private cities(sc: Scope) {
    return this.q<{ country: string | null; city: string | null; sessions: number; visitors: number }>(Prisma.sql`
      SELECT s.country, s.city, count(*)::int AS sessions, count(DISTINCT coalesce(s."visitorId", s."clientId"))::int AS visitors
      FROM ${this.sessions(sc)} GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 200`);
  }

  private conversions(sc: Scope) {
    return this.q<{ type: string; name: string; count: number; sessions: number }>(Prisma.sql`
      SELECT e.type, coalesce(e.name, '(unnamed)') AS name, count(*)::int AS count, count(DISTINCT e."sessionId")::int AS sessions
      FROM ${this.events(sc, ['conversion', 'form_submit'])} GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 200`);
  }

  /**
   * One row per visitor: everything their visits in the period add up to.
   * A visitor is the long-lived visitor id, or for people who have not accepted cookies the daily anonymous id.
   * The id sent to the dashboard is a hash, so the browser's own ids never leave the API.
   */
  private visitorRows(sc: Scope, take: number, offset: number) {
    const first = (col: string) => Prisma.raw(`(array_agg(s."${col}" ORDER BY s."startedAt"))[1]`);
    const last = (col: string) => Prisma.raw(`(array_agg(s."${col}" ORDER BY s."startedAt" DESC))[1]`);
    return this.q<VisitorRow>(Prisma.sql`
      WITH v AS (
        SELECT md5(coalesce(s."visitorId", s."clientId")) AS id,
          bool_and(s.anonymous) AS anonymous, bool_or(s."isReturning") AS "isReturning",
          min(s."startedAt") AS "firstSeenAt", max(s."lastSeenAt") AS "lastSeenAt",
          count(*)::int AS visits, sum(s."pageviewCount")::int AS pageviews, sum(s."durationMs")::float AS "durationMs",
          ${last('country')} AS country, ${last('city')} AS city, ${last('device')} AS device, ${last('browser')} AS browser, ${last('os')} AS os,
          ${first('source')} AS source, ${first('referrerHost')} AS "referrerHost",
          ${first('utmSource')} AS "utmSource", ${first('utmMedium')} AS "utmMedium", ${first('utmCampaign')} AS "utmCampaign",
          ${first('landingPath')} AS "landingPath", ${last('exitPath')} AS "exitPath",
          array_agg(s.id ORDER BY s."startedAt" DESC) AS "sessionIds"
        FROM ${this.sessions(sc)}
        GROUP BY 1 ORDER BY max(s."lastSeenAt") DESC, 1 LIMIT ${take} OFFSET ${offset}),
      ev AS (
        SELECT v.id,
          count(*) FILTER (WHERE e.type = 'click')::int AS clicks,
          count(*) FILTER (WHERE e.type = 'form_submit')::int AS "formSubmits",
          count(*) FILTER (WHERE e.type = 'conversion')::int AS conversions,
          count(*) FILTER (WHERE e.type IN (${Prisma.join([...ERROR_TYPES])}))::int AS errors,
          array_agg(DISTINCT e.path) FILTER (WHERE e.type = 'pageview') AS pages,
          array_agg(DISTINCT coalesce(e.name, '(unnamed)')) FILTER (WHERE e.type = 'conversion') AS "conversionNames"
        FROM v CROSS JOIN LATERAL unnest(v."sessionIds") AS sid JOIN "WebEvent" e ON e."sessionId" = sid
        GROUP BY 1)
      SELECT v.*, coalesce(ev.clicks, 0) AS clicks, coalesce(ev."formSubmits", 0) AS "formSubmits", coalesce(ev.conversions, 0) AS conversions,
        coalesce(ev.errors, 0) AS errors, coalesce(ev.pages, '{}') AS pages, coalesce(ev."conversionNames", '{}') AS "conversionNames"
      FROM v LEFT JOIN ev ON ev.id = v.id ORDER BY v."lastSeenAt" DESC, v.id`);
  }

  private eventWhere(sc: Scope, types: readonly string[]): Prisma.WebEventWhereInput {
    const { f } = sc;
    return {
      organizationId: sc.org,
      type: { in: [...types] },
      ts: { gte: sc.start, lt: sc.end },
      ...(f.path && { path: f.path }),
      ...((f.country || f.device || f.browser) && { session: { ...(f.country && { country: f.country }), ...(f.device && { device: f.device }), ...(f.browser && { browser: f.browser }) } }),
    };
  }

  private async errorRows(sc: Scope, take: number) {
    const rows = await this.prisma.webEvent.findMany({
      where: this.eventWhere(sc, ERROR_TYPES),
      orderBy: { ts: 'desc' },
      take,
      select: { id: true, ts: true, type: true, path: true, data: true, sessionId: true, session: { select: { browser: true, os: true, device: true, country: true } } },
    });
    return rows.map((r) => {
      const d = (r.data ?? {}) as Record<string, unknown>;
      const message =
        r.type === 'js_error' ? String(d.message ?? 'Script error') : r.type === 'api_error' ? `${d.method ?? 'GET'} ${d.url ?? ''} → ${d.status ? `HTTP ${d.status}` : 'no response'}` : `Page not found${d.ref ? ` (linked from ${d.ref})` : ''}`;
      return { id: r.id, time: r.ts, type: r.type, message, page: r.path, source: (d.source as string) ?? null, line: (d.line as number) ?? null, stack: (d.stack as string) ?? null, ...r.session, sessionId: r.sessionId };
    });
  }

  private sessionWhereInput(sc: Scope): Prisma.WebSessionWhereInput {
    const { f } = sc;
    return {
      organizationId: sc.org,
      startedAt: { gte: sc.start, lt: sc.end },
      ...(f.country && { country: f.country }),
      ...(f.device && { device: f.device }),
      ...(f.browser && { browser: f.browser }),
      ...(f.path && { events: { some: { type: 'pageview', path: f.path } } }),
    };
  }

  /* ---------------- Admin API ---------------- */

  async report(org: string, f: Filters) {
    const sc = this.scope(org, f);
    const all = { ...sc, f: { tz: f.tz } as Filters }; // filter choices ignore the active filters
    const [totals, daily, pages, clicks, sources, campaigns, countries, cities, devices, browsers, systems, conversions, optCountries, optBrowsers, optPaths] = await Promise.all([
      this.totals(sc),
      this.daily(sc),
      this.pages(sc),
      this.clicks(sc),
      this.sources(sc),
      this.campaigns(sc),
      this.bySession(sc, 'country'),
      this.cities(sc),
      this.bySession(sc, 'device'),
      this.bySession(sc, 'browser'),
      this.bySession(sc, 'os'),
      this.conversions(sc),
      this.bySession(all, 'country'),
      this.bySession(all, 'browser'),
      this.q<{ path: string }>(Prisma.sql`SELECT e.path FROM ${this.events(all, ['pageview'])} GROUP BY 1 ORDER BY count(*) DESC LIMIT 200`),
    ]);
    return {
      range: { from: sc.from, to: sc.to, tz: f.tz },
      totals,
      daily,
      pages,
      clicks,
      sources,
      campaigns,
      countries,
      cities,
      devices,
      browsers,
      systems,
      conversions,
      options: {
        countries: optCountries.map((r) => r.name).filter((n): n is string => !!n),
        browsers: optBrowsers.map((r) => r.name).filter((n): n is string => !!n),
        paths: optPaths.map((r) => r.path),
      },
    };
  }

  async live(org: string) {
    const since = new Date(Date.now() - LIVE_WINDOW_MS);
    const where = { organizationId: org, lastSeenAt: { gte: since } };
    const [count, sessions] = await Promise.all([
      this.prisma.webSession.count({ where }),
      this.prisma.webSession.findMany({ where, orderBy: { lastSeenAt: 'desc' }, take: 25, select: { id: true, exitPath: true, country: true, city: true, device: true, source: true, lastSeenAt: true } }),
    ]);
    return { count, sessions };
  }

  async errors(org: string, f: Filters) {
    const sc = this.scope(org, f);
    const [items, total] = await Promise.all([this.errorRows(sc, 300), this.prisma.webEvent.count({ where: this.eventWhere(sc, ERROR_TYPES) })]);
    return { total, items };
  }

  async sessionList(org: string, f: Filters, offset: number) {
    const where = this.sessionWhereInput(this.scope(org, f));
    const [total, items] = await Promise.all([
      this.prisma.webSession.count({ where }),
      this.prisma.webSession.findMany({ where, orderBy: { startedAt: 'desc' }, skip: offset, take: 50, omit: { organizationId: true, clientId: true } }),
    ]);
    return { total, items };
  }

  /** Visitors in the period, most recently seen first, each with their latest visits. */
  async visitorList(org: string, f: Filters, offset: number) {
    const sc = this.scope(org, f);
    const [[{ total }], rows] = await Promise.all([
      this.q<{ total: number }>(Prisma.sql`SELECT count(DISTINCT coalesce(s."visitorId", s."clientId"))::int AS total FROM ${this.sessions(sc)}`),
      this.visitorRows(sc, 50, offset),
    ]);
    const shown = rows.flatMap((r) => r.sessionIds.slice(0, 20));
    const sessions = shown.length
      ? await this.prisma.webSession.findMany({
          where: { organizationId: org, id: { in: shown } },
          select: { id: true, startedAt: true, landingPath: true, exitPath: true, pageviewCount: true, durationMs: true, source: true, referrerHost: true, utmSource: true, utmCampaign: true },
        })
      : [];
    const byId = new Map(sessions.map((s) => [s.id, s]));
    const items = rows.map(({ sessionIds, ...r }) => ({ ...r, sessions: sessionIds.slice(0, 20).flatMap((id) => byId.get(id) ?? []) }));
    return { total, items };
  }

  async session(org: string, id: string) {
    const session = await this.prisma.webSession.findFirst({
      where: { id, organizationId: org },
      omit: { organizationId: true, clientId: true },
      include: { events: { orderBy: { ts: 'asc' }, take: 2000, select: { id: true, type: true, name: true, path: true, ts: true, data: true } } },
    });
    if (!session) throw new NotFoundException('Session not found');
    const visits = session.visitorId ? await this.prisma.webSession.count({ where: { organizationId: org, visitorId: session.visitorId } }) : 1;
    return { ...session, visits };
  }

  async exportCsv(org: string, f: Filters, dataset: Dataset): Promise<string> {
    const sc = this.scope(org, f);
    const named = (rows: { name: string | null }[], as: string) => rows.map(({ name, ...r }) => ({ [as]: name ?? '(unknown)', ...r }));
    switch (dataset) {
      case 'pages':
        return toCsv(await this.pages(sc), ['path', 'views', 'sessions', 'entries', 'exits', 'avgTimeMs', 'avgScroll', 'avgLoadMs', 'avgLcpMs']);
      case 'clicks':
        return toCsv(await this.clicks(sc), ['label', 'href', 'clicks', 'sessions']);
      case 'sources':
        return toCsv(await this.sources(sc), ['source', 'referrer', 'sessions', 'bounces']);
      case 'campaigns':
        return toCsv(await this.campaigns(sc), ['source', 'medium', 'campaign', 'sessions', 'bounces']);
      case 'countries':
        return toCsv(named(await this.bySession(sc, 'country'), 'country'), ['country', 'sessions', 'visitors']);
      case 'cities':
        return toCsv(await this.cities(sc), ['country', 'city', 'sessions', 'visitors']);
      case 'devices':
        return toCsv(named(await this.bySession(sc, 'device'), 'device'), ['device', 'sessions', 'visitors']);
      case 'browsers':
        return toCsv(named(await this.bySession(sc, 'browser'), 'browser'), ['browser', 'sessions', 'visitors']);
      case 'systems':
        return toCsv(named(await this.bySession(sc, 'os'), 'os'), ['os', 'sessions', 'visitors']);
      case 'conversions':
        return toCsv(await this.conversions(sc), ['type', 'name', 'count', 'sessions']);
      case 'errors':
        return toCsv(await this.errorRows(sc, 10_000), ['time', 'type', 'message', 'page', 'source', 'line', 'browser', 'os', 'device', 'country', 'sessionId']);
      case 'sessions': {
        const rows = await this.prisma.webSession.findMany({ where: this.sessionWhereInput(sc), orderBy: { startedAt: 'desc' }, take: 20_000, omit: { organizationId: true, clientId: true } });
        return toCsv(rows, ['id', 'startedAt', 'lastSeenAt', 'durationMs', 'pageviewCount', 'landingPath', 'exitPath', 'source', 'referrerHost', 'utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent', 'country', 'city', 'device', 'browser', 'os', 'isReturning', 'anonymous', 'visitorId']);
      }
      case 'visitors': {
        const rows = await this.visitorRows(sc, 20_000, 0);
        return toCsv(
          rows.map((r) => ({ ...r, visitor: r.id.slice(0, 8), pages: r.pages.join(' | '), conversionNames: r.conversionNames.join(' | ') })),
          ['visitor', 'firstSeenAt', 'lastSeenAt', 'visits', 'pageviews', 'durationMs', 'country', 'city', 'device', 'browser', 'os', 'source', 'referrerHost', 'utmSource', 'utmMedium', 'utmCampaign', 'landingPath', 'exitPath', 'clicks', 'formSubmits', 'conversions', 'conversionNames', 'errors', 'pages', 'isReturning', 'anonymous'],
        );
      }
      case 'events': {
        const rows = await this.prisma.webEvent.findMany({
          where: this.eventWhere(sc, ['pageview', 'click', 'page_leave', 'form_submit', 'conversion', 'js_error', 'api_error', 'not_found', 'perf']),
          orderBy: { ts: 'desc' },
          take: 50_000,
          select: { ts: true, sessionId: true, type: true, name: true, path: true, data: true },
        });
        return toCsv(rows, ['ts', 'sessionId', 'type', 'name', 'path', 'data']);
      }
    }
  }
}
