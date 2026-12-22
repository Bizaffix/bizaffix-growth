import * as cheerio from 'cheerio';
import type { TechCategory, TechItem } from '@bizaffix/shared';

/**
 * Detects the technology a website is built with (CMS, framework, hosting, analytics...)
 * from the homepage HTML and response headers. Pure function — no network.
 */

interface Rule {
  name: string;
  category: TechCategory;
  /** Response header name → pattern its value must match. */
  header?: Record<string, RegExp>;
  /** Pattern matched against <script src> URLs. A capture group, if any, is the version. */
  script?: RegExp;
  /** Pattern matched against <link href> URLs (stylesheets, preconnects). */
  link?: RegExp;
  /** Pattern matched against the raw HTML. */
  html?: RegExp;
  /** Pattern matched against <meta name="generator">. A capture group, if any, is the version. */
  generator?: RegExp;
  /** Pattern matched against cookie names from Set-Cookie. */
  cookie?: RegExp;
  /** Also mark these as detected (e.g. WooCommerce implies WordPress). */
  implies?: string[];
}

const RULES: Rule[] = [
  /* ---- CMS & site builders ---- */
  { name: 'WordPress', category: 'CMS', generator: /wordpress\s*([\d.]+)?/i, script: /\/wp-(?:content|includes)\//i, link: /\/wp-(?:content|includes)\//i, header: { link: /api\.w\.org/i }, implies: ['PHP'] },
  { name: 'Shopify', category: 'Ecommerce', script: /cdn\.shopify\.com/i, header: { 'x-shopid': /./, 'x-shopify-stage': /./ }, html: /Shopify\.theme/ },
  { name: 'Wix', category: 'Site builder', generator: /wix\.com/i, header: { 'x-wix-request-id': /./ }, html: /static\.wixstatic\.com/i },
  { name: 'Squarespace', category: 'Site builder', generator: /squarespace/i, html: /static1\.squarespace\.com/i },
  { name: 'Webflow', category: 'Site builder', generator: /webflow/i, html: /data-wf-(?:page|site)=/i },
  { name: 'Framer', category: 'Site builder', generator: /framer/i, html: /framerusercontent\.com/i },
  { name: 'GoDaddy Website Builder', category: 'Site builder', generator: /go daddy website builder|godaddy/i, html: /img1\.wsimg\.com/i },
  { name: 'Hostinger Website Builder', category: 'Site builder', generator: /hostinger|zyro/i, html: /zyrosite\.com|assets\.zyrosite/i },
  { name: 'Joomla', category: 'CMS', generator: /joomla!?\s*([\d.]+)?/i, implies: ['PHP'] },
  { name: 'Drupal', category: 'CMS', generator: /drupal\s*([\d.]+)?/i, header: { 'x-drupal-cache': /./, 'x-generator': /drupal/i }, implies: ['PHP'] },
  { name: 'Ghost', category: 'CMS', generator: /ghost\s*([\d.]+)?/i },
  { name: 'HubSpot CMS', category: 'CMS', header: { 'x-hs-hub-id': /./ }, html: /hs-sites\.com|hubspotusercontent/i },
  { name: 'Magento', category: 'Ecommerce', html: /Mage\.Cookies|\/static\/version\d+\/frontend\//i, implies: ['PHP'] },
  { name: 'WooCommerce', category: 'Ecommerce', script: /\/plugins\/woocommerce\//i, html: /woocommerce-(?:page|no-js)/i, implies: ['WordPress'] },
  { name: 'BigCommerce', category: 'Ecommerce', html: /cdn\d*\.bigcommerce\.com/i },

  /* ---- WordPress page builders & plugins ---- */
  { name: 'Elementor', category: 'Page builder', generator: /elementor\s*([\d.]+)?/i, html: /elementor-(?:kit|section|widget)/i, implies: ['WordPress'] },
  { name: 'Divi', category: 'Page builder', html: /et_pb_|\/themes\/Divi\//i, implies: ['WordPress'] },
  { name: 'WPBakery', category: 'Page builder', generator: /wpbakery|visual composer/i, html: /vc_row|js_composer/i, implies: ['WordPress'] },
  { name: 'Yoast SEO', category: 'SEO', html: /yoast seo plugin|yoast-schema-graph/i, implies: ['WordPress'] },
  { name: 'Rank Math', category: 'SEO', html: /rank math/i, implies: ['WordPress'] },
  { name: 'WP Rocket', category: 'Performance', html: /wp-rocket|data-rocket-/i, implies: ['WordPress'] },
  { name: 'LiteSpeed Cache', category: 'Performance', header: { 'x-litespeed-cache': /./ }, html: /litespeed-cache/i },
  { name: 'Contact Form 7', category: 'Forms', script: /contact-form-7/i, implies: ['WordPress'] },

  /* ---- JS frameworks ---- */
  { name: 'Next.js', category: 'JS framework', header: { 'x-powered-by': /next\.js/i }, html: /__NEXT_DATA__|\/_next\/static\//, implies: ['React'] },
  { name: 'Nuxt', category: 'JS framework', html: /__NUXT__|\/_nuxt\//, implies: ['Vue.js'] },
  { name: 'Gatsby', category: 'JS framework', generator: /gatsby\s*([\d.]+)?/i, html: /id="___gatsby"/, implies: ['React'] },
  { name: 'Astro', category: 'JS framework', generator: /astro\s*v?([\d.]+)?/i, html: /<astro-island/i },
  { name: 'Angular', category: 'JS framework', html: /ng-version="([\d.]+)"/i },
  { name: 'React', category: 'JS library', html: /data-reactroot|react-dom(?:\.production)?(?:\.min)?\.js/i },
  { name: 'Vue.js', category: 'JS library', html: /data-v-[0-9a-f]{8}|vue(?:\.runtime)?(?:\.global)?(?:\.prod)?(?:\.min)?\.js/i },
  { name: 'Svelte', category: 'JS framework', html: /class="[^"]*svelte-[a-z0-9]+/i },
  { name: 'jQuery', category: 'JS library', script: /jquery[.-]?(\d+\.\d+(?:\.\d+)?)?(?:\.slim)?(?:\.min)?\.js/i },

  /* ---- CSS ---- */
  { name: 'Bootstrap', category: 'CSS framework', script: /bootstrap(?:\.bundle)?(?:\.min)?\.js/i, link: /bootstrap(?:\.min)?\.css/i },
  { name: 'Google Fonts', category: 'Fonts', link: /fonts\.(?:googleapis|gstatic)\.com/i },
  { name: 'Font Awesome', category: 'Fonts', link: /font-?awesome/i, script: /kit\.fontawesome\.com|font-?awesome/i },

  /* ---- Analytics & marketing ---- */
  { name: 'Google Analytics', category: 'Analytics', script: /google-analytics\.com\/(?:analytics|ga)\.js|googletagmanager\.com\/gtag\/js/i, html: /gtag\(\s*['"]config['"]\s*,\s*['"]G-/ },
  { name: 'Google Tag Manager', category: 'Tag manager', script: /googletagmanager\.com\/gtm\.js/i, html: /googletagmanager\.com\/ns\.html|GTM-[A-Z0-9]{4,}/ },
  { name: 'Meta Pixel', category: 'Marketing', html: /connect\.facebook\.net\/[^/]+\/fbevents\.js|fbq\(\s*['"]init/i },
  { name: 'Google Ads', category: 'Marketing', html: /googleadservices\.com|gtag\(\s*['"]config['"]\s*,\s*['"]AW-/i },
  { name: 'LinkedIn Insight', category: 'Marketing', html: /snap\.licdn\.com\/li\.lms-analytics/i },
  { name: 'TikTok Pixel', category: 'Marketing', html: /analytics\.tiktok\.com/i },
  { name: 'Hotjar', category: 'Analytics', html: /static\.hotjar\.com|hjSetting/i },
  { name: 'Microsoft Clarity', category: 'Analytics', html: /clarity\.ms\/tag/i },
  { name: 'Plausible', category: 'Analytics', script: /plausible\.io\/js/i },
  { name: 'Vercel Analytics', category: 'Analytics', html: /\/_vercel\/(?:insights|speed-insights)\/script\.js|va\.vercel-scripts\.com/i },
  { name: 'HubSpot', category: 'Marketing', script: /js\.hs-scripts\.com|js\.hsforms\.net|js\.hs-analytics\.net/i },
  { name: 'Mailchimp', category: 'Marketing', html: /chimpstatic\.com|list-manage\.com/i },

  /* ---- Chat & support ---- */
  { name: 'WhatsApp chat button', category: 'Live chat', html: /(?:wa\.me|api\.whatsapp\.com\/send)/i },
  { name: 'Tawk.to', category: 'Live chat', html: /embed\.tawk\.to/i },
  { name: 'Intercom', category: 'Live chat', html: /widget\.intercom\.io|intercomSettings/i },
  { name: 'Zendesk Chat', category: 'Live chat', html: /static\.zdassets\.com|zopim/i },
  { name: 'Crisp', category: 'Live chat', html: /client\.crisp\.chat/i },
  { name: 'Tidio', category: 'Live chat', html: /code\.tidio\.co/i },
  { name: 'LiveChat', category: 'Live chat', html: /cdn\.livechatinc\.com/i },
  { name: 'Drift', category: 'Live chat', html: /js\.driftt\.com/i },

  /* ---- Booking & payments ---- */
  { name: 'Calendly', category: 'Booking', html: /assets\.calendly\.com|calendly\.com\//i },
  { name: 'Stripe', category: 'Payments', script: /js\.stripe\.com/i },
  { name: 'PayPal', category: 'Payments', script: /paypal\.com\/sdk|paypalobjects\.com/i },
  { name: 'Google reCAPTCHA', category: 'Security', script: /google\.com\/recaptcha|recaptcha\/api\.js/i },
  { name: 'Cloudflare Turnstile', category: 'Security', script: /challenges\.cloudflare\.com\/turnstile/i },

  /* ---- Hosting, CDN & servers ---- */
  { name: 'Cloudflare', category: 'CDN', header: { server: /cloudflare/i, 'cf-ray': /./ } },
  { name: 'Vercel', category: 'Hosting', header: { server: /vercel/i, 'x-vercel-id': /./ } },
  { name: 'Netlify', category: 'Hosting', header: { server: /netlify/i, 'x-nf-request-id': /./ } },
  { name: 'Amazon CloudFront', category: 'CDN', header: { via: /cloudfront/i, 'x-amz-cf-id': /./ } },
  { name: 'Amazon S3', category: 'Hosting', header: { server: /AmazonS3/i } },
  { name: 'Fastly', category: 'CDN', header: { 'x-served-by': /cache-/i, via: /varnish|fastly/i, 'x-fastly-request-id': /./ } },
  { name: 'Akamai', category: 'CDN', header: { server: /akamai/i, 'x-akamai-transformed': /./ } },
  { name: 'Hostinger', category: 'Hosting', header: { platform: /hostinger/i, 'x-hcdn-request-id': /./, server: /hcdn/i } },
  { name: 'GitHub Pages', category: 'Hosting', header: { server: /github\.com/i } },
  { name: 'Firebase Hosting', category: 'Hosting', header: { 'x-firebase-hosting': /./ } },
  { name: 'WP Engine', category: 'Hosting', header: { 'x-powered-by': /wp engine/i, wpe: /./ } },
  { name: 'Kinsta', category: 'Hosting', header: { 'x-kinsta-cache': /./ } },
  { name: 'Nginx', category: 'Web server', header: { server: /nginx\/?([\d.]+)?/i } },
  { name: 'Apache', category: 'Web server', header: { server: /apache\/?([\d.]+)?/i } },
  { name: 'LiteSpeed', category: 'Web server', header: { server: /litespeed/i } },
  { name: 'Microsoft IIS', category: 'Web server', header: { server: /microsoft-iis\/?([\d.]+)?/i }, implies: ['ASP.NET'] },
  { name: 'Caddy', category: 'Web server', header: { server: /caddy/i } },

  /* ---- Languages ---- */
  { name: 'PHP', category: 'Language', header: { 'x-powered-by': /php\/?([\d.]+)?/i }, cookie: /^PHPSESSID$/ },
  { name: 'ASP.NET', category: 'Language', header: { 'x-powered-by': /asp\.net/i, 'x-aspnet-version': /./ }, cookie: /^ASP\.NET_SessionId$/i },
  { name: 'Express', category: 'Language', header: { 'x-powered-by': /^express$/i }, implies: ['Node.js'] },
  { name: 'Node.js', category: 'Language' },
  { name: 'Laravel', category: 'Language', cookie: /^laravel_session$/i, implies: ['PHP'] },
  { name: 'Django', category: 'Language', cookie: /^csrftoken$/, html: /csrfmiddlewaretoken/ },
];

/** Category order for display: what the site is built on first. */
export const TECH_CATEGORY_ORDER: TechCategory[] = [
  'CMS', 'Site builder', 'Ecommerce', 'Page builder', 'JS framework', 'JS library', 'CSS framework', 'Language',
  'Web server', 'Hosting', 'CDN', 'Analytics', 'Tag manager', 'Marketing', 'SEO', 'Performance', 'Live chat',
  'Booking', 'Forms', 'Payments', 'Security', 'Fonts',
];

export function detectStack(html: string, headers: Record<string, string>): TechItem[] {
  const $ = cheerio.load(html);
  const scripts = $('script[src]').map((_, el) => $(el).attr('src') ?? '').get();
  const links = $('link[href]').map((_, el) => $(el).attr('href') ?? '').get();
  const generators = $('meta[name="generator" i]').map((_, el) => $(el).attr('content') ?? '').get();
  const cookies = (headers['set-cookie'] ?? '')
    .split(/,(?=\s*[^;,=\s]+=)/)
    .map((c) => c.split('=')[0].trim())
    .filter(Boolean);
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));

  const found = new Map<string, TechItem>();
  const hit = (rule: Rule, evidence: string, version?: string) => {
    const prev = found.get(rule.name);
    if (prev) {
      if (!prev.version && version) prev.version = version;
      return;
    }
    found.set(rule.name, { name: rule.name, category: rule.category, ...(version ? { version } : {}), evidence });
  };
  const versionFrom = (m: RegExpMatchArray | null | undefined) => (m?.[1] && /\d/.test(m[1]) ? m[1].replace(/\.$/, '') : undefined);

  for (const rule of RULES) {
    for (const [name, re] of Object.entries(rule.header ?? {})) {
      const v = h[name];
      if (v !== undefined && re.test(v)) hit(rule, `${name} header`, versionFrom(v.match(re)));
    }
    if (rule.generator) {
      for (const g of generators) {
        const m = g.match(rule.generator);
        if (m) hit(rule, 'generator tag', versionFrom(m));
      }
    }
    if (rule.script) {
      for (const s of scripts) {
        const m = s.match(rule.script);
        if (m) hit(rule, 'script', versionFrom(m) ?? versionFrom(s.match(/[?&]ver=(\d+(?:\.\d+)+)/)));
      }
    }
    if (rule.link && links.some((l) => rule.link!.test(l))) hit(rule, 'stylesheet');
    if (rule.cookie && cookies.some((c) => rule.cookie!.test(c))) hit(rule, 'cookie');
    if (rule.html) {
      const m = html.match(rule.html);
      if (m) hit(rule, 'page code', versionFrom(m));
    }
  }

  // Add implied technologies (e.g. Elementor → WordPress → PHP).
  const byName = new Map(RULES.map((r) => [r.name, r]));
  const queue = [...found.keys()];
  while (queue.length) {
    const rule = byName.get(queue.shift()!);
    for (const name of rule?.implies ?? []) {
      const target = byName.get(name);
      if (target && !found.has(name)) {
        found.set(name, { name, category: target.category, evidence: `used by ${rule!.name}` });
        queue.push(name);
      }
    }
  }

  const order = (c: TechCategory) => TECH_CATEGORY_ORDER.indexOf(c);
  return [...found.values()].sort((a, b) => order(a.category) - order(b.category) || a.name.localeCompare(b.name));
}

/** Compares dotted versions: negative if a < b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
