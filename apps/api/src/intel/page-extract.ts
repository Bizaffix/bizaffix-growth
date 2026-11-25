import * as cheerio from 'cheerio';

/** Pure HTML → facts extraction used by the Company Research Agent. No network. */

export interface PageFacts {
  title: string;
  description: string;
  text: string;
  emails: string[];
  phones: string[];
  socialLinks: Record<string, string>;
  technologies: string[];
  internalLinks: { href: string; text: string }[];
}

const SOCIAL: Record<string, RegExp> = {
  linkedin: /linkedin\.com\/(company|in|school)\//i,
  facebook: /facebook\.com\/(?!sharer|share|dialog|plugins|tr\b)/i,
  instagram: /instagram\.com\/(?!p\/|explore)/i,
  x: /(twitter|x)\.com\/(?!intent|share|home)/i,
  youtube: /youtube\.com\/(@|c\/|channel\/|user\/)/i,
  tiktok: /tiktok\.com\/@/i,
};

const TECH: [string, RegExp][] = [
  ['WordPress', /wp-content|wp-includes/i],
  ['Shopify', /cdn\.shopify\.com|Shopify\.theme/i],
  ['Wix', /static\.wixstatic\.com|wix\.com/i],
  ['Squarespace', /squarespace/i],
  ['Webflow', /webflow\.(com|io)|data-wf-page/i],
  ['Next.js', /__NEXT_DATA__|\/_next\//i],
  ['React', /data-reactroot|react-dom/i],
  ['Angular', /ng-version/i],
  ['Vue', /data-v-[0-9a-f]{6}|__vue__/i],
  ['jQuery', /jquery(\.min)?\.js/i],
  ['Bootstrap', /bootstrap(\.min)?\.(css|js)/i],
  ['Google Analytics', /gtag\(|googletagmanager\.com\/gtag|google-analytics\.com/i],
  ['Google Tag Manager', /googletagmanager\.com\/gtm\.js/i],
  ['Meta Pixel', /connect\.facebook\.net\/.*fbevents\.js/i],
  ['HubSpot', /js\.hs-scripts\.com|hubspot/i],
  ['Intercom', /widget\.intercom\.io/i],
  ['Tawk.to', /embed\.tawk\.to/i],
  ['Cloudflare', /cdn-cgi\//i],
];

const IGNORED_EMAIL = /\.(png|jpe?g|gif|svg|webp)$|example\.com|sentry|wixpress|@2x/i;

export function extractPageFacts(html: string, pageUrl: string): PageFacts {
  const $ = cheerio.load(html);
  const base = new URL(pageUrl);

  const emails = new Set<string>();
  const phones = new Set<string>();
  const socialLinks: Record<string, string> = {};
  const internalLinks: { href: string; text: string }[] = [];

  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') ?? '').trim();
    if (href.toLowerCase().startsWith('mailto:')) {
      const e = decodeURIComponent(href.slice(7).split('?')[0]).toLowerCase();
      if (e.includes('@') && !IGNORED_EMAIL.test(e)) emails.add(e);
      return;
    }
    if (href.toLowerCase().startsWith('tel:')) {
      const p = href.slice(4).replace(/[^\d+]/g, '');
      if (p.length >= 7) phones.add(p);
      return;
    }
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      return;
    }
    for (const [name, re] of Object.entries(SOCIAL)) {
      if (!socialLinks[name] && re.test(u.toString())) socialLinks[name] = u.toString().split('?')[0];
    }
    if (u.hostname === base.hostname && /^https?:$/.test(u.protocol)) {
      u.hash = '';
      internalLinks.push({ href: u.toString(), text: $(el).text().replace(/\s+/g, ' ').trim().slice(0, 80) });
    }
  });

  $('script, style, noscript, svg, iframe').remove();
  const text = $('body').text().replace(/\s+/g, ' ').trim();
  for (const m of text.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)) {
    const e = m[0].toLowerCase();
    if (!IGNORED_EMAIL.test(e)) emails.add(e);
  }

  return {
    title: $('head > title').first().text().trim(),
    description: $('meta[name="description"]').attr('content')?.trim() ?? '',
    text,
    emails: [...emails].slice(0, 10),
    phones: [...phones].slice(0, 5),
    socialLinks,
    technologies: TECH.filter(([, re]) => re.test(html)).map(([n]) => n),
    internalLinks,
  };
}

/** Picks up to `max` internal pages most likely to describe the company. */
export function pickResearchPages(links: { href: string; text: string }[], homepage: string, max = 3): string[] {
  const score = (l: { href: string; text: string }) => {
    const s = `${l.href} ${l.text}`.toLowerCase();
    if (/about|who-we-are|company|team/.test(s)) return 3;
    if (/service|solution|what-we-do|product|pricing/.test(s)) return 2;
    if (/contact/.test(s)) return 1;
    return 0;
  };
  const home = homepage.replace(/\/$/, '');
  const seen = new Set<string>();
  return links
    .filter((l) => score(l) > 0 && l.href.replace(/\/$/, '') !== home && !/\.(pdf|jpg|png|zip)$/i.test(l.href))
    .sort((a, b) => score(b) - score(a))
    .filter((l) => {
      const k = l.href.replace(/\/$/, '');
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, max)
    .map((l) => l.href);
}
