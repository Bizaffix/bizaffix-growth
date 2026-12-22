import { BadGatewayException } from '@nestjs/common';

/** Thin wrappers over GA4 Admin/Data API and Search Console API using an OAuth access token. */

async function gfetch(token: string, url: string, body?: unknown): Promise<any> {
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new BadGatewayException(`Google API ${res.status}: ${json?.error?.message ?? 'request failed'}`);
  return json;
}

export async function listGa4Properties(token: string) {
  const out: { propertyId: string; name: string; account: string }[] = [];
  let pageToken: string | undefined;
  do {
    const url = new URL('https://analyticsadmin.googleapis.com/v1beta/accountSummaries');
    url.searchParams.set('pageSize', '200');
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const json = await gfetch(token, url.toString());
    for (const acc of json.accountSummaries ?? []) {
      for (const p of acc.propertySummaries ?? []) {
        out.push({ propertyId: String(p.property).replace('properties/', ''), name: p.displayName, account: acc.displayName });
      }
    }
    pageToken = json.nextPageToken;
  } while (pageToken);
  return out;
}

export async function listSearchConsoleSites(token: string) {
  const json = await gfetch(token, 'https://www.googleapis.com/webmasters/v3/sites');
  return (json.siteEntry ?? [])
    .filter((s: any) => s.permissionLevel !== 'siteUnverifiedUser')
    .map((s: any) => ({ siteUrl: s.siteUrl as string, permission: s.permissionLevel as string }));
}

type Row = { dims: string[]; mets: number[] };

async function runReport(token: string, propertyId: string, body: object): Promise<Row[]> {
  const json = await gfetch(token, `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`, body);
  return (json.rows ?? []).map((r: any) => ({
    dims: (r.dimensionValues ?? []).map((d: any) => d.value),
    mets: (r.metricValues ?? []).map((m: any) => Number(m.value)),
  }));
}

const dims = (...names: string[]) => names.map((name) => ({ name }));
const mets = (...names: string[]) => names.map((name) => ({ name }));

/** Events GA4 collects by itself. Everything else is an action the site chose to track (leads, booking clicks...). */
const AUTOMATIC_EVENTS = [
  'page_view', 'session_start', 'first_visit', 'user_engagement', 'scroll', 'click', 'file_download', 'form_start', 'form_submit',
  'video_start', 'video_progress', 'video_complete', 'view_search_results',
];

export async function ga4Report(token: string, propertyId: string, days: number) {
  const dateRanges = [{ startDate: `${days}daysAgo`, endDate: 'today' }];
  const top = (dimension: string, metric = 'sessions', limit = 10) =>
    runReport(token, propertyId, {
      dateRanges,
      dimensions: dims(dimension),
      metrics: mets(metric),
      orderBys: [{ metric: { metricName: metric }, desc: true }],
      limit,
    }).then((rows) => rows.map((r) => ({ name: r.dims[0] || '(not set)', value: r.mets[0] })));

  const [totals, daily, channels, countries, cities, devices, browsers, os, landingPages, pages, newVsReturning, actions, realtime] =
    await Promise.all([
      runReport(token, propertyId, {
        dateRanges,
        metrics: mets('activeUsers', 'newUsers', 'sessions', 'screenPageViews', 'engagementRate', 'averageSessionDuration', 'bounceRate', 'keyEvents'),
      }),
      runReport(token, propertyId, {
        dateRanges,
        dimensions: dims('date'),
        metrics: mets('activeUsers', 'sessions'),
        orderBys: [{ dimension: { dimensionName: 'date' } }],
      }),
      top('sessionDefaultChannelGroup'),
      top('country'),
      top('city'),
      top('deviceCategory'),
      top('browser'),
      top('operatingSystem'),
      top('landingPagePlusQueryString'),
      top('pagePath', 'screenPageViews'),
      top('newVsReturning', 'activeUsers'),
      runReport(token, propertyId, {
        dateRanges,
        dimensions: dims('eventName'),
        metrics: mets('eventCount'),
        dimensionFilter: { notExpression: { filter: { fieldName: 'eventName', inListFilter: { values: AUTOMATIC_EVENTS } } } },
        orderBys: [{ metric: { metricName: 'eventCount' }, desc: true }],
        limit: 10,
      }).then((rows) => rows.map((r) => ({ name: r.dims[0], value: r.mets[0] }))),
      gfetch(token, `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runRealtimeReport`, {
        metrics: mets('activeUsers'),
      }).then((j) => Number(j.rows?.[0]?.metricValues?.[0]?.value ?? 0)).catch(() => null),
    ]);

  const t = totals[0]?.mets ?? [];
  return {
    totals: {
      users: t[0] ?? 0,
      newUsers: t[1] ?? 0,
      sessions: t[2] ?? 0,
      pageViews: t[3] ?? 0,
      engagementRate: t[4] ?? 0,
      avgSessionDurationSec: t[5] ?? 0,
      bounceRate: t[6] ?? 0,
      conversions: t[7] ?? 0,
    },
    realtimeActiveUsers: realtime,
    daily: daily.map((r) => ({ date: `${r.dims[0].slice(0, 4)}-${r.dims[0].slice(4, 6)}-${r.dims[0].slice(6, 8)}`, users: r.mets[0], sessions: r.mets[1] })),
    channels,
    countries,
    cities,
    devices,
    browsers,
    operatingSystems: os,
    landingPages,
    topPages: pages,
    newVsReturning,
    actions,
  };
}

export async function searchConsoleReport(token: string, siteUrl: string, days: number) {
  const end = new Date();
  const start = new Date(Date.now() - days * 24 * 3600 * 1000);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const base = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const q = (dimensions: string[], rowLimit = 10) =>
    gfetch(token, base, { startDate: fmt(start), endDate: fmt(end), dimensions, rowLimit }).then((j) =>
      (j.rows ?? []).map((r: any) => ({
        key: r.keys?.[0] ?? '',
        clicks: r.clicks,
        impressions: r.impressions,
        ctr: r.ctr,
        position: r.position,
      })),
    );
  const [totalsRows, queries, pages] = await Promise.all([q([], 1), q(['query'], 15), q(['page'], 10)]);
  const t = totalsRows[0] ?? { clicks: 0, impressions: 0, ctr: 0, position: 0 };
  return { totals: { clicks: t.clicks, impressions: t.impressions, ctr: t.ctr, position: t.position }, queries, pages };
}
