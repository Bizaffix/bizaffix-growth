import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from './analyzer';
import { CollectedData } from './collector';

function site(html: string, overrides: Partial<CollectedData> = {}): CollectedData {
  return {
    inputUrl: 'https://acme.test/',
    page: {
      url: 'https://acme.test/',
      finalUrl: 'https://acme.test/',
      status: 200,
      headers: {
        'strict-transport-security': 'max-age=31536000',
        'content-security-policy': "default-src 'self'; frame-ancestors 'self'",
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'strict-origin',
      },
      redirects: [],
      bytes: html.length,
      ttfbMs: 200,
      totalMs: 300,
    },
    html,
    httpRedirectsToHttps: true,
    robotsTxt: { found: true, body: 'User-agent: *\nSitemap: https://acme.test/sitemap.xml' },
    sitemap: { found: true, url: 'https://acme.test/sitemap.xml' },
    linkChecks: [],
    pageSpeed: null,
    ...overrides,
  };
}

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

const GOOD_HTML = `<!doctype html><html lang="en"><head>
<title>Acme Dental Clinic in London | Family Dentist</title>
<meta name="description" content="Acme Dental is a family dental clinic in London offering check-ups, implants and emergency care. Book online today.">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="canonical" href="https://acme.test/">
<meta property="og:title" content="Acme Dental"><meta property="og:image" content="https://acme.test/og.png">
<script type="application/ld+json">{"@type":"Dentist"}</script>
</head><body><h1>Family dentist in London</h1><p>${words(400)}</p>
<img src="/a.webp" alt="Clinic">
<form><label for="e">Email</label><input id="e" type="email"></form>
<a href="tel:+44123">Call</a><footer>© ${new Date().getFullYear()} Acme</footer>
</body></html>`;

test('a well-built site scores high with no critical findings', () => {
  const r = analyze(site(GOOD_HTML));
  assert.equal(r.findings.filter((f) => f.severity === 'critical').length, 0);
  assert.ok(r.overallScore >= 90, `expected >= 90, got ${r.overallScore}`);
  assert.equal(r.scores.performance, null, 'performance is unknown without PageSpeed data');
});

test('a weak site gets critical findings and service recommendations', () => {
  const html = `<html><head></head><body><p>Welcome</p><img src="/a.jpg"></body></html>`;
  const r = analyze(
    site(html, {
      page: { ...site('').page, finalUrl: 'http://acme.test/', headers: {} },
      httpRedirectsToHttps: false,
      robotsTxt: { found: false, body: '' },
      sitemap: { found: false, url: null },
    }),
  );
  const titles = r.findings.map((f) => f.title);
  assert.ok(titles.includes('Site is not served over HTTPS'));
  assert.ok(titles.includes('Missing page title'));
  assert.ok(titles.includes('No viewport meta tag'));
  assert.ok(titles.includes('No clear way to get in touch'));
  assert.equal(r.findings[0].severity, 'critical', 'findings are sorted most severe first');
  assert.ok(r.overallScore < 60, `expected < 60, got ${r.overallScore}`);
  const services = r.recommendedServices.map((s) => s.key);
  assert.ok(services.includes('WEBSITE_REDESIGN'));
  assert.ok(services.includes('SECURITY'));
});

test('robots.txt that blocks everything is critical', () => {
  const r = analyze(site(GOOD_HTML, { robotsTxt: { found: true, body: 'User-agent: *\nDisallow: /' } }));
  assert.ok(r.findings.some((f) => f.title === 'robots.txt blocks the whole site' && f.severity === 'critical'));
});

test('PageSpeed metrics produce Core Web Vitals findings and a performance score', () => {
  const r = analyze(
    site(GOOD_HTML, {
      pageSpeed: {
        strategy: 'mobile',
        scores: { performance: 40, accessibility: 90, seo: 95 },
        metrics: { lcpMs: 5200, cls: 0.3, tbtMs: 900 },
        failedAudits: [],
      },
    }),
  );
  assert.ok(r.findings.some((f) => f.title === 'Slow Largest Contentful Paint' && f.severity === 'critical'));
  assert.ok(r.findings.some((f) => f.title === 'Layout shifts while loading'));
  assert.ok(typeof r.scores.performance === 'number' && r.scores.performance < 60);
});
