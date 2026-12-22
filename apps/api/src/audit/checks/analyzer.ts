import * as cheerio from 'cheerio';
import {
  AUDIT_CATEGORIES,
  AuditCategory,
  AuditFinding,
  AuditScores,
  BIZAFFIX_SERVICES,
  BizaffixServiceKey,
  RecommendedService,
  Severity,
  TechItem,
} from '@bizaffix/shared';
import { CollectedData } from './collector';
import { compareVersions, detectStack } from './stack';

/**
 * Turns collected site data into findings and 0-100 scores per category.
 * Pure function — no network — so it is easy to unit test and to re-run on stored rawData.
 */

const PENALTY: Record<Severity, number> = { critical: 30, warning: 12, info: 4 };

/** Relative weight of each category in the overall score. */
const WEIGHTS: Record<AuditCategory, number> = {
  performance: 20,
  seo: 20,
  security: 15,
  accessibility: 10,
  mobile: 10,
  technical: 10,
  content: 10,
  images: 5,
};

export interface AnalysisResult {
  overallScore: number;
  scores: AuditScores;
  findings: AuditFinding[];
  recommendedServices: RecommendedService[];
  facts: Record<string, unknown>;
  /** Technology the site is built with ("Built with" in the report). */
  techStack: TechItem[];
}

export function analyze(data: CollectedData): AnalysisResult {
  const $ = cheerio.load(data.html);
  const findings: AuditFinding[] = [];
  const add = (category: AuditCategory, severity: Severity, title: string, detail: string, recommendation: string) =>
    findings.push({ category, severity, title, detail, recommendation });

  const headers = data.page.headers;
  const finalUrl = new URL(data.page.finalUrl);
  const text = $('body').text().replace(/\s+/g, ' ').trim();
  const wordCount = text ? text.split(' ').length : 0;

  /* ---------- Technical ---------- */
  if (data.page.status >= 400) {
    add('technical', 'critical', `Homepage returns HTTP ${data.page.status}`, 'Visitors and search engines cannot load the page.', 'Fix the server error so the homepage returns HTTP 200.');
  }
  if (data.page.redirects.length > 2) {
    add('technical', 'warning', 'Long redirect chain', `${data.page.redirects.length} redirects before the page loads.`, 'Point links and DNS directly at the final URL to remove extra redirects.');
  }
  if (!data.robotsTxt.found) {
    add('technical', 'warning', 'robots.txt missing', 'No robots.txt file was found.', 'Add a robots.txt that references your sitemap.');
  } else if (/^\s*disallow:\s*\/\s*$/im.test(data.robotsTxt.body)) {
    add('technical', 'critical', 'robots.txt blocks the whole site', 'robots.txt contains "Disallow: /".', 'Remove the blanket disallow unless the site should be hidden from search engines.');
  }
  if (!data.sitemap.found) {
    add('technical', 'warning', 'XML sitemap missing', 'No sitemap.xml was found.', 'Generate an XML sitemap and submit it in Google Search Console.');
  }
  const broken = data.linkChecks.filter((l) => l.status !== null && l.status >= 400);
  if (broken.length) {
    add('technical', broken.length > 2 ? 'critical' : 'warning', `${broken.length} broken internal link(s)`, broken.map((b) => `${b.url} (${b.status})`).slice(0, 5).join(', '), 'Fix or redirect broken links.');
  }
  if (data.page.ttfbMs > 1800) {
    add('technical', 'warning', 'Slow server response', `Server took ~${data.page.ttfbMs} ms to respond.`, 'Improve hosting, enable caching or use a CDN.');
  }

  /* ---------- Security ---------- */
  if (finalUrl.protocol !== 'https:') {
    add('security', 'critical', 'Site is not served over HTTPS', 'Browsers mark the site as "Not secure".', 'Install a TLS certificate and redirect all HTTP traffic to HTTPS.');
  } else if (data.httpRedirectsToHttps === false) {
    add('security', 'warning', 'HTTP does not redirect to HTTPS', 'The http:// version does not redirect to https://.', 'Add a permanent 301 redirect from HTTP to HTTPS.');
  }
  const secHeaders: [string, Severity, string][] = [
    ['strict-transport-security', 'warning', 'HSTS'],
    ['content-security-policy', 'info', 'Content-Security-Policy'],
    ['x-content-type-options', 'info', 'X-Content-Type-Options'],
    ['referrer-policy', 'info', 'Referrer-Policy'],
  ];
  for (const [h, sev, label] of secHeaders) {
    if (!headers[h]) add('security', sev, `Missing ${label} header`, `The ${label} security header is not set.`, `Configure the ${label} header on the web server.`);
  }
  if (!headers['x-frame-options'] && !/frame-ancestors/i.test(headers['content-security-policy'] ?? '')) {
    add('security', 'info', 'Clickjacking protection missing', 'Neither X-Frame-Options nor CSP frame-ancestors is set.', 'Set X-Frame-Options: SAMEORIGIN or a CSP frame-ancestors directive.');
  }
  const poweredBy = headers['x-powered-by'];
  if (poweredBy) {
    add('security', 'info', 'Server technology exposed', `X-Powered-By: ${poweredBy}`, 'Remove the X-Powered-By header to avoid revealing the tech stack.');
  }

  /* ---------- SEO ---------- */
  const title = $('head > title').first().text().trim();
  const description = $('meta[name="description"]').attr('content')?.trim() ?? '';
  const h1s = $('h1');
  if (!title) add('seo', 'critical', 'Missing page title', 'The <title> tag is empty or missing.', 'Write a unique 50–60 character title with the main keyword.');
  else if (title.length < 15 || title.length > 65) add('seo', 'warning', 'Title length not optimal', `Title is ${title.length} characters: "${title}".`, 'Keep titles between 15 and 65 characters.');
  if (!description) add('seo', 'warning', 'Missing meta description', 'No meta description was found.', 'Add a 120–160 character description that encourages clicks.');
  else if (description.length < 70 || description.length > 170) add('seo', 'info', 'Meta description length not optimal', `Description is ${description.length} characters.`, 'Keep meta descriptions between 70 and 170 characters.');
  if (h1s.length === 0) add('seo', 'warning', 'No H1 heading', 'The page has no <h1>.', 'Add one H1 that describes the page topic.');
  else if (h1s.length > 1) add('seo', 'info', 'Multiple H1 headings', `Found ${h1s.length} H1 tags.`, 'Use a single H1 per page.');
  if (!$('link[rel="canonical"]').attr('href')) add('seo', 'info', 'No canonical URL', 'No <link rel="canonical"> was found.', 'Add a canonical link to avoid duplicate-content issues.');
  if (/noindex/i.test($('meta[name="robots"]').attr('content') ?? '') || /noindex/i.test(headers['x-robots-tag'] ?? '')) {
    add('seo', 'critical', 'Page is set to noindex', 'Search engines are told not to index this page.', 'Remove the noindex directive.');
  }
  if (!$('meta[property="og:title"]').length || !$('meta[property="og:image"]').length) {
    add('seo', 'info', 'Incomplete Open Graph tags', 'og:title or og:image is missing.', 'Add Open Graph tags so shared links look good on social media.');
  }
  if (!$('script[type="application/ld+json"]').length) {
    add('seo', 'info', 'No structured data', 'No JSON-LD schema markup found.', 'Add Organization/LocalBusiness schema markup.');
  }

  /* ---------- Mobile ---------- */
  const viewport = $('meta[name="viewport"]').attr('content') ?? '';
  if (!viewport) add('mobile', 'critical', 'No viewport meta tag', 'The page will not scale correctly on phones.', 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.');
  else if (/user-scalable\s*=\s*no|maximum-scale\s*=\s*1(\.0)?\b/i.test(viewport)) {
    add('mobile', 'warning', 'Zoom is disabled', 'The viewport prevents users from zooming.', 'Allow pinch-zoom for accessibility.');
  }

  /* ---------- Accessibility (static checks; PageSpeed adds more) ---------- */
  if (!$('html').attr('lang')) add('accessibility', 'warning', 'Missing page language', '<html> has no lang attribute.', 'Set <html lang="en"> (or the correct language).');
  const unlabeledInputs = $('input:not([type="hidden"]):not([type="submit"]):not([type="button"])').filter((_, el) => {
    const id = $(el).attr('id');
    return !$(el).attr('aria-label') && !$(el).attr('aria-labelledby') && !(id && $(`label[for="${id}"]`).length) && !$(el).closest('label').length;
  }).length;
  if (unlabeledInputs) add('accessibility', 'warning', `${unlabeledInputs} form field(s) without labels`, 'Screen readers cannot describe these fields.', 'Add <label> elements or aria-label attributes.');

  /* ---------- Images ---------- */
  const imgs = $('img');
  const missingAlt = imgs.filter((_, el) => $(el).attr('alt') === undefined).length;
  if (missingAlt) add('images', missingAlt > 5 ? 'warning' : 'info', `${missingAlt} of ${imgs.length} images missing alt text`, 'Alt text helps accessibility and image SEO.', 'Add descriptive alt attributes to meaningful images.');
  const legacyFormats = imgs.filter((_, el) => /\.(png|jpe?g|gif|bmp)(\?|$)/i.test($(el).attr('src') ?? '')).length;
  if (imgs.length >= 4 && legacyFormats / imgs.length > 0.7) {
    add('images', 'info', 'Images use older formats', `${legacyFormats} images are PNG/JPEG/GIF.`, 'Serve WebP or AVIF to reduce page weight.');
  }
  const noLazy = imgs.filter((_, el) => $(el).attr('loading') !== 'lazy').length;
  if (imgs.length > 8 && noLazy / imgs.length > 0.8) {
    add('images', 'info', 'Images are not lazy-loaded', `${noLazy} images load immediately.`, 'Add loading="lazy" to below-the-fold images.');
  }

  /* ---------- Content & conversion ---------- */
  if (wordCount < 250) add('content', 'warning', 'Thin homepage content', `Only ~${wordCount} words of visible text.`, 'Explain services, benefits and proof (case studies, testimonials) in more depth.');
  const hasEmail = /[\w.+-]+@[\w-]+\.[\w.]+/.test(text) || $('a[href^="mailto:"]').length > 0;
  const hasPhone = $('a[href^="tel:"]').length > 0;
  const hasForm = $('form').length > 0;
  if (!hasEmail && !hasPhone && !hasForm && !/contact/i.test($('a').text())) {
    add('content', 'critical', 'No clear way to get in touch', 'No contact form, email, phone, or contact link found on the homepage.', 'Add a visible contact call-to-action.');
  } else if (!hasForm) {
    add('content', 'info', 'No lead capture form on homepage', 'Visitors must navigate away to contact you.', 'Add a short enquiry form or booking widget to capture leads.');
  }
  const year = new Date().getFullYear();
  const copyright = text.match(/(?:©|copyright)\s*(?:\d{4}\s*[-–]\s*)?(\d{4})/i);
  if (copyright && Number(copyright[1]) < year - 1) {
    add('content', 'info', 'Outdated copyright year', `Footer shows ${copyright[1]}.`, 'Update the footer — an old year makes the site look unmaintained.');
  }
  /* ---------- Tech stack ---------- */
  const techStack = detectStack(data.html, headers);
  const tech = (name: string) => techStack.find((t) => t.name === name);
  const hasChat = /intercom|drift|tawk|crisp|hubspot.*conversations|livechat|zendesk|tidio/i.test(data.html) || techStack.some((t) => t.category === 'Live chat' && t.name !== 'WhatsApp chat button');
  const jq = tech('jQuery');
  if (jq?.version && compareVersions(jq.version, '3.5.0') < 0) {
    add('security', 'warning', `Outdated jQuery ${jq.version}`, 'jQuery versions before 3.5.0 have known cross-site scripting (XSS) vulnerabilities.', 'Update jQuery to the latest 3.x release (or update the theme/plugins that load it).');
  }
  const exposed = techStack.find((t) => t.version && t.evidence === 'generator tag' && t.category === 'CMS');
  if (exposed) {
    add('security', 'info', `${exposed.name} version is publicly visible`, `The page announces ${exposed.name} ${exposed.version} in its generator tag, which helps attackers target known bugs.`, `Hide the generator tag and keep ${exposed.name} and its plugins up to date.`);
  }
  if (!techStack.some((t) => t.category === 'Analytics' || t.category === 'Tag manager')) {
    add('technical', 'info', 'No visitor analytics found', 'No Google Analytics, Tag Manager or similar tool was detected, so visits and leads are not being measured.', 'Install Google Analytics 4 (or Tag Manager) to track visitors and conversions.');
  }

  /* ---------- Performance (PageSpeed when available, else heuristics) ---------- */
  const ps = data.pageSpeed;
  if (ps?.metrics.lcpMs && ps.metrics.lcpMs > 2500) {
    add('performance', ps.metrics.lcpMs > 4000 ? 'critical' : 'warning', 'Slow Largest Contentful Paint', `LCP is ${(ps.metrics.lcpMs / 1000).toFixed(1)}s on mobile (good: ≤2.5s).`, 'Optimize the hero image, reduce render-blocking resources, and use a CDN.');
  }
  if (ps?.metrics.cls != null && ps.metrics.cls > 0.1) {
    add('performance', ps.metrics.cls > 0.25 ? 'critical' : 'warning', 'Layout shifts while loading', `CLS is ${ps.metrics.cls.toFixed(2)} (good: ≤0.1).`, 'Set width/height on images and reserve space for embeds.');
  }
  if (ps?.metrics.tbtMs && ps.metrics.tbtMs > 600) {
    add('performance', 'warning', 'Heavy JavaScript blocks the page', `Total Blocking Time is ${Math.round(ps.metrics.tbtMs)} ms.`, 'Remove unused scripts and defer third-party tags.');
  }
  const pageKb = Math.round(data.page.bytes / 1024);
  if (pageKb > 500) add('performance', 'info', 'Large HTML document', `Homepage HTML is ${pageKb} KB.`, 'Reduce inline scripts/styles and markup size.');
  const blockingScripts = $('head script[src]:not([async]):not([defer]):not([type="module"])').length;
  if (blockingScripts > 3) add('performance', 'warning', `${blockingScripts} render-blocking scripts`, 'Scripts in <head> without async/defer delay rendering.', 'Add defer/async to non-critical scripts.');

  /* ---------- Scores ---------- */
  const scores: AuditScores = {};
  for (const cat of AUDIT_CATEGORIES) {
    const penalty = findings.filter((f) => f.category === cat).reduce((s, f) => s + PENALTY[f.severity], 0);
    scores[cat] = Math.max(0, 100 - penalty);
  }
  // Prefer Lighthouse scores where we have them, blended with our own checks.
  if (ps?.scores.performance != null) scores.performance = Math.round(ps.scores.performance * 0.7 + scores.performance! * 0.3);
  if (ps?.scores.accessibility != null) scores.accessibility = Math.round(ps.scores.accessibility * 0.7 + scores.accessibility! * 0.3);
  if (ps?.scores.seo != null) scores.seo = Math.round(ps.scores.seo * 0.4 + scores.seo! * 0.6);
  if (!ps) {
    // Without Lighthouse we cannot measure real performance/accessibility reliably — don't pretend to.
    if (!findings.some((f) => f.category === 'performance')) scores.performance = null;
  }

  let weighted = 0;
  let totalWeight = 0;
  for (const cat of AUDIT_CATEGORIES) {
    const s = scores[cat];
    if (s == null) continue;
    weighted += s * WEIGHTS[cat];
    totalWeight += WEIGHTS[cat];
  }
  const overallScore = totalWeight ? Math.round(weighted / totalWeight) : 0;

  const severityRank: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
  findings.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

  return {
    overallScore,
    scores,
    findings,
    recommendedServices: recommendServices(scores, findings, { hasChat, hasForm }),
    facts: {
      finalUrl: data.page.finalUrl,
      title,
      description,
      wordCount,
      imageCount: imgs.length,
      ttfbMs: data.page.ttfbMs,
      pageKb,
      server: headers['server'] ?? null,
      hasContactForm: hasForm,
      hasLiveChat: hasChat,
      pageSpeedAvailable: !!ps,
      pageSpeedError: data.pageSpeedError,
      lighthouse: ps?.scores ?? null,
      coreWebVitals: ps?.metrics ?? null,
      builtWith: techStack.filter((t) => ['CMS', 'Site builder', 'Ecommerce', 'Page builder', 'JS framework', 'Hosting'].includes(t.category)).map((t) => t.name),
    },
    techStack,
  };
}

function recommendServices(
  scores: AuditScores,
  findings: AuditFinding[],
  ctx: { hasChat: boolean; hasForm: boolean },
): RecommendedService[] {
  const out: RecommendedService[] = [];
  const add = (key: BizaffixServiceKey, reason: string) => out.push({ key, name: BIZAFFIX_SERVICES[key], reason });
  const low = (c: AuditCategory, t = 70) => scores[c] != null && scores[c]! < t;
  const criticalCount = findings.filter((f) => f.severity === 'critical').length;

  if (criticalCount >= 3 || (low('mobile', 60) && low('content', 60))) add('WEBSITE_REDESIGN', 'Several critical issues across mobile, content and technical areas suggest a rebuild is more cost-effective than patching.');
  if (low('performance')) add('PERFORMANCE', 'Page speed is below recommended thresholds, which hurts conversions and rankings.');
  if (low('seo') || low('technical')) add('SEO', 'On-page and technical SEO gaps limit organic visibility.');
  if (low('security')) add('SECURITY', 'Missing HTTPS hardening and security headers.');
  if (low('accessibility')) add('ACCESSIBILITY', 'Accessibility issues exclude users and create legal risk in some markets.');
  if (low('content')) add('CONTENT', 'Homepage content and calls-to-action are not converting visitors into leads.');
  if (!ctx.hasChat) add('AI_AUTOMATION', 'No live chat or assistant — an AI chatbot can capture and qualify leads 24/7.');
  return out;
}
