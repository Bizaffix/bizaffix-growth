import * as cheerio from 'cheerio';
import { FetchResult, safeFetch } from './safe-fetch';

/** Everything the analyzer needs, gathered from the live site. Pure data, no scoring. */
export interface CollectedData {
  inputUrl: string;
  page: Omit<FetchResult, 'body'>;
  html: string;
  httpRedirectsToHttps: boolean | null;
  robotsTxt: { found: boolean; body: string };
  sitemap: { found: boolean; url: string | null };
  linkChecks: { url: string; status: number | null; error?: string }[];
  pageSpeed: PageSpeedData | null;
  pageSpeedError?: string;
}

export interface PageSpeedData {
  strategy: 'mobile';
  scores: { performance?: number; accessibility?: number; bestPractices?: number; seo?: number };
  metrics: { lcpMs?: number; cls?: number; tbtMs?: number; fcpMs?: number; speedIndexMs?: number };
  /** Lighthouse audits that failed, for extra findings. */
  failedAudits: { id: string; title: string; score: number | null }[];
}

const MAX_LINKS_TO_CHECK = 15;

export class SiteUnavailableError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function collect(url: URL): Promise<CollectedData> {
  const pageRes = await safeFetch(url);
  if (pageRes.status >= 400) {
    // Scoring an error page would produce a misleading report. Many sites also block bots with 403/429.
    throw new SiteUnavailableError(
      `Website returned HTTP ${pageRes.status}. It may be down or blocking automated checks.`,
      pageRes.status,
    );
  }
  const { body: html, ...page } = pageRes;
  const finalUrl = new URL(pageRes.finalUrl);

  const [httpRedirectsToHttps, robotsTxt, pageSpeed] = await Promise.all([
    checkHttpRedirect(finalUrl),
    fetchText(new URL('/robots.txt', finalUrl)),
    fetchPageSpeed(finalUrl.toString()).then(
      (data) => ({ data, error: undefined as string | undefined }),
      (e: Error) => ({ data: null, error: e.message }),
    ),
  ]);

  const sitemapFromRobots = robotsTxt.found
    ? robotsTxt.body.match(/^\s*sitemap:\s*(\S+)/im)?.[1] ?? null
    : null;
  const sitemapUrl = sitemapFromRobots ?? new URL('/sitemap.xml', finalUrl).toString();
  const sitemapRes = await fetchText(new URL(sitemapUrl, finalUrl), false);

  const linkChecks = await checkLinks(html, finalUrl);

  return {
    inputUrl: url.toString(),
    page,
    html,
    httpRedirectsToHttps,
    robotsTxt,
    sitemap: { found: sitemapRes.found, url: sitemapRes.found ? sitemapUrl : null },
    linkChecks,
    pageSpeed: pageSpeed.data,
    pageSpeedError: pageSpeed.error,
  };
}

async function fetchText(url: URL, keepBody = true): Promise<{ found: boolean; body: string }> {
  try {
    const res = await safeFetch(url, { timeoutMs: 8000 });
    const found = res.status === 200 && !/<html/i.test(res.body.slice(0, 500));
    return { found, body: keepBody && found ? res.body.slice(0, 20_000) : '' };
  } catch {
    return { found: false, body: '' };
  }
}

/** Does http://host redirect to https? null if the site could not be checked. */
async function checkHttpRedirect(finalUrl: URL): Promise<boolean | null> {
  if (finalUrl.protocol !== 'https:') return false;
  try {
    const http = new URL(finalUrl.toString());
    http.protocol = 'http:';
    const res = await safeFetch(http, { method: 'GET', readBody: false, timeoutMs: 8000 });
    return res.finalUrl.startsWith('https://');
  } catch {
    return null;
  }
}

/** Checks a sample of internal links for broken responses (4xx/5xx). */
async function checkLinks(html: string, base: URL) {
  const $ = cheerio.load(html);
  const urls = new Set<string>();
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href || /^(mailto:|tel:|javascript:|#)/i.test(href)) return;
    try {
      const u = new URL(href, base);
      u.hash = '';
      if (u.hostname === base.hostname && u.toString() !== base.toString()) urls.add(u.toString());
    } catch {
      /* ignore malformed */
    }
  });

  const sample = [...urls].slice(0, MAX_LINKS_TO_CHECK);
  return Promise.all(
    sample.map(async (link) => {
      try {
        let res = await safeFetch(link, { method: 'HEAD', timeoutMs: 8000 });
        // Some servers reject HEAD; retry with GET before calling a link broken.
        if (res.status === 405 || res.status === 403) res = await safeFetch(link, { readBody: false, timeoutMs: 8000 });
        return { url: link, status: res.status };
      } catch (e) {
        return { url: link, status: null, error: (e as Error).message };
      }
    }),
  );
}

/** Google PageSpeed Insights (Lighthouse). Works without a key at low volume; set PAGESPEED_API_KEY for production. */
async function fetchPageSpeed(url: string): Promise<PageSpeedData | null> {
  if (process.env.PAGESPEED_DISABLED === 'true') return null;
  const api = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
  api.searchParams.set('url', url);
  api.searchParams.set('strategy', 'mobile');
  for (const c of ['performance', 'accessibility', 'best-practices', 'seo']) api.searchParams.append('category', c);
  if (process.env.PAGESPEED_API_KEY) api.searchParams.set('key', process.env.PAGESPEED_API_KEY);

  const res = await fetch(api, { signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw new Error(`PageSpeed API returned ${res.status}`);
  const json: any = await res.json();
  const lh = json.lighthouseResult;
  if (!lh) return null;

  const score = (k: string) => (lh.categories?.[k]?.score != null ? Math.round(lh.categories[k].score * 100) : undefined);
  const metric = (k: string) => lh.audits?.[k]?.numericValue as number | undefined;

  const failedAudits = Object.values<any>(lh.audits ?? {})
    .filter((a) => a.scoreDisplayMode === 'binary' || a.scoreDisplayMode === 'numeric')
    .filter((a) => a.score !== null && a.score < 0.5)
    .map((a) => ({ id: a.id, title: a.title, score: a.score }))
    .slice(0, 40);

  return {
    strategy: 'mobile',
    scores: {
      performance: score('performance'),
      accessibility: score('accessibility'),
      bestPractices: score('best-practices'),
      seo: score('seo'),
    },
    metrics: {
      lcpMs: metric('largest-contentful-paint'),
      cls: metric('cumulative-layout-shift'),
      tbtMs: metric('total-blocking-time'),
      fcpMs: metric('first-contentful-paint'),
      speedIndexMs: metric('speed-index'),
    },
    failedAudits,
  };
}
