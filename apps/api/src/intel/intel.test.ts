import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractPageFacts, pickResearchPages } from './page-extract';
import { QualificationInput, scoreLead } from './qualification';
import { ruleBasedProfile } from './research.service';

const cfg = { targetIndustries: ['healthcare', 'real estate'], targetCountries: ['uk', 'usa'] };
const base: QualificationInput = {
  industry: null, country: null, hasWebsite: true, auditScore: null, hasBusinessEmail: false,
  hasPhone: false, placeRating: null, placeReviewCount: null, likelyNeedsCount: 0, estimatedSize: null, existingCustomer: false,
};

test('target-market business with a weak website scores HIGH', () => {
  const r = scoreLead({ ...base, industry: 'Healthcare', country: 'UK', auditScore: 42, hasBusinessEmail: true, hasPhone: true, placeReviewCount: 120, placeRating: 4.6, likelyNeedsCount: 3 }, cfg);
  assert.equal(r.priority, 'HIGH');
  assert.ok(r.score >= 80, `score ${r.score}`);
  assert.ok(r.reasons.some((x) => x.includes('target industry')));
});

test('off-target business with a strong website scores LOW', () => {
  const r = scoreLead({ ...base, industry: 'Mining', country: 'Chile', auditScore: 95 }, cfg);
  assert.equal(r.priority, 'LOW');
});

test('a website missing only from the map data is not scored as "no website"', () => {
  const lead = { ...base, industry: 'Healthcare', country: 'UK', hasWebsite: false };
  const confirmed = scoreLead(lead, cfg);
  const unknown = scoreLead({ ...lead, websiteUnknown: true }, cfg);
  assert.equal(confirmed.breakdown.website, 25);
  assert.equal(unknown.breakdown.website, 10);
  assert.ok(!unknown.reasons.some((r) => r.includes('no website')));
});

test('no website is a strong opportunity signal', () => {
  const withSite = scoreLead({ ...base, industry: 'Healthcare', country: 'UK', auditScore: 90 }, cfg);
  const noSite = scoreLead({ ...base, industry: 'Healthcare', country: 'UK', hasWebsite: false }, cfg);
  assert.ok(noSite.score > withSite.score);
});

test('existing customers are penalized and score is clamped to 0..100', () => {
  const r = scoreLead({ ...base, existingCustomer: true, industry: 'Mining', country: 'Chile', auditScore: 99 }, cfg);
  assert.ok(r.score >= 0 && r.score <= 100);
  assert.ok(r.reasons.some((x) => x.includes('already a won customer')));
});

const HTML = `<html><head><title>Acme Realty</title><meta name="description" content="Homes in London">
<script src="/wp-content/themes/x.js"></script><script src="https://www.googletagmanager.com/gtag/js?id=G-1"></script></head>
<body><a href="/about-us">About us</a><a href="/services">Our services</a><a href="/contact">Contact</a><a href="/blog/post">Blog</a>
<a href="mailto:info@acme.test">Email</a><a href="tel:+44 20 1234 5678">Call</a>
<a href="https://www.linkedin.com/company/acme">LinkedIn</a><a href="https://facebook.com/sharer/sharer.php?u=x">Share</a>
<a href="https://www.facebook.com/acmerealty">FB</a><p>Write to sales@acme.test or logo@2x.png</p><script>var x = "hidden@track.test"</script></body></html>`;

test('extracts business contacts, socials and technologies', () => {
  const f = extractPageFacts(HTML, 'https://acme.test/');
  assert.deepEqual(f.emails.sort(), ['info@acme.test', 'sales@acme.test']);
  assert.deepEqual(f.phones, ['+442012345678']);
  assert.equal(f.socialLinks.linkedin, 'https://www.linkedin.com/company/acme');
  assert.equal(f.socialLinks.facebook, 'https://www.facebook.com/acmerealty', 'share links are ignored');
  assert.ok(f.technologies.includes('WordPress'));
  assert.ok(f.technologies.includes('Google Analytics'));
});

test('picks about/services/contact pages for research', () => {
  const f = extractPageFacts(HTML, 'https://acme.test/');
  assert.deepEqual(pickResearchPages(f.internalLinks, 'https://acme.test/'), [
    'https://acme.test/about-us',
    'https://acme.test/services',
    'https://acme.test/contact',
  ]);
});

test('rule-based profile flags needs without an LLM', () => {
  const f = extractPageFacts(HTML, 'https://acme.test/');
  const p = ruleBasedProfile(f, f.technologies, null);
  assert.equal(p.summary, 'Homes in London');
  assert.ok(p.likelyNeeds.some((n) => n.service === 'AI_AUTOMATION'));
});

test('specific Maps categories match broad target industries', () => {
  const r = scoreLead({ ...base, industry: 'Dentist' }, cfg);
  assert.equal(r.breakdown.industry, 20);
});
