import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anonymousId, applyEvents, classifySource, csvCell, eventTime, parseUserAgent, toCsv, TrackSchema } from './tracking.logic';
import { dayStart, resolveRange } from './tracking.service';

test('traffic sources are classified from the referrer, UTM values and ad click ids', () => {
  assert.equal(classifySource({}), 'direct');
  assert.equal(classifySource({ referrerHost: 'www.bizaffix.com', siteHost: 'bizaffix.com' }), 'direct');
  assert.equal(classifySource({ referrerHost: 'www.google.com.pk' }), 'search');
  assert.equal(classifySource({ referrerHost: 'l.facebook.com' }), 'social');
  assert.equal(classifySource({ referrerHost: 't.co' }), 'social');
  assert.equal(classifySource({ referrerHost: 'max.com' }), 'referral');
  assert.equal(classifySource({ referrerHost: 'news.example.org' }), 'referral');
  assert.equal(classifySource({ referrerHost: 'www.google.com', clickId: 'gclid' }), 'ads');
  assert.equal(classifySource({ utmSource: 'facebook', utmMedium: 'cpc' }), 'ads');
  assert.equal(classifySource({ utmSource: 'mailchimp', utmMedium: 'email' }), 'email');
  assert.equal(classifySource({ utmSource: 'linkedin', utmMedium: 'social' }), 'social');
  assert.equal(classifySource({ utmSource: 'partner-site' }), 'campaign');
});

test('device, browser and system come from the user agent', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  const edge = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0';
  const androidTablet = 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
  const firefoxMac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0';
  assert.deepEqual(parseUserAgent(iphone), { device: 'mobile', browser: 'Safari', os: 'iOS' });
  assert.deepEqual(parseUserAgent(edge), { device: 'desktop', browser: 'Edge', os: 'Windows' });
  assert.deepEqual(parseUserAgent(androidTablet), { device: 'tablet', browser: 'Chrome', os: 'Android' });
  assert.deepEqual(parseUserAgent(firefoxMac), { device: 'desktop', browser: 'Firefox', os: 'macOS' });
  assert.deepEqual(parseUserAgent(''), { device: 'desktop', browser: null, os: null });
});

test('the payload keeps only known fields and rejects oversized input', () => {
  const ok = TrackSchema.parse({
    ua: 'x',
    sid: 'abcdefgh12345678',
    secret: 'dropped',
    events: [{ t: 'click', ts: 1, p: '/', d: { label: 'Book a call', password: 'hunter2', value: 'typed text' } }],
  });
  assert.equal('secret' in ok, false);
  assert.deepEqual(ok.events[0].d, { label: 'Book a call' });

  const event = { t: 'pageview', ts: 1, p: '/' };
  assert.equal(TrackSchema.safeParse({ ua: 'x', events: [] }).success, false);
  assert.equal(TrackSchema.safeParse({ ua: 'x', events: Array(51).fill(event) }).success, false);
  assert.equal(TrackSchema.safeParse({ ua: 'x', events: [{ ...event, t: 'keystroke' }] }).success, false);
  assert.equal(TrackSchema.safeParse({ ua: 'x', events: [{ ...event, d: { label: 'x'.repeat(81) } }] }).success, false);
  assert.equal(TrackSchema.safeParse({ ua: 'x', sid: 'bad id!', events: [event] }).success, false);
  assert.equal(TrackSchema.safeParse({ ua: 'x', events: [{ ...event, d: { ms: -5 } }] }).success, false);
});

test('a session accumulates page views, exit page and duration', () => {
  const t = (min: number) => new Date(Date.UTC(2026, 11, 22, 10, min));
  const start = { startedAt: t(0), lastSeenAt: t(0), exitPath: '/', pageviewCount: 0 };

  const one = applyEvents(start, [{ type: 'pageview', path: '/', ts: t(0) }]);
  assert.equal(one.pageviewCount, 1); // a bounce: one page
  assert.equal(one.durationMs, 0);

  const more = applyEvents(one, [
    { type: 'click', path: '/about', ts: t(4) },
    { type: 'pageview', path: '/about', ts: t(2) },
    { type: 'pageview', path: '/contact', ts: t(3) },
  ]);
  assert.equal(more.pageviewCount, 3);
  assert.equal(more.exitPath, '/contact'); // a click does not change the exit page
  assert.equal(more.durationMs, 4 * 60_000);

  const late = applyEvents(more, [{ type: 'pageview', path: '/old', ts: t(1) }]);
  assert.equal(late.exitPath, '/contact'); // an event that arrives late does not move the exit page back
  assert.equal(late.pageviewCount, 4);
});

test('a wrong browser clock falls back to the time the event was received', () => {
  const now = Date.UTC(2026, 11, 22);
  assert.equal(eventTime(now - 5000, now).getTime(), now - 5000);
  assert.equal(eventTime(0, now).getTime(), now);
});

test('the anonymous id changes every day and does not contain the IP address', () => {
  const a = anonymousId('salt', '203.0.113.7', 'ua', new Date('2026-12-22T10:00:00Z'));
  assert.equal(a, anonymousId('salt', '203.0.113.7', 'ua', new Date('2026-12-22T23:00:00Z')));
  assert.notEqual(a, anonymousId('salt', '203.0.113.7', 'ua', new Date('2026-12-23T00:00:01Z')));
  assert.notEqual(a, anonymousId('salt', '203.0.113.8', 'ua', new Date('2026-12-22T10:00:00Z')));
  assert.equal(a.includes('203.0.113.7'), false);
});

test('CSV escapes quotes and stops spreadsheet formulas', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvCell(-5), '-5');
  assert.equal(csvCell(null), '');
  assert.equal(toCsv([{ a: 1, b: 'x\ny' }]), 'a,b\r\n1,"x\ny"\r\n');
  assert.equal(toCsv([], ['a', 'b']), 'a,b\r\n');
});

test('report periods follow the chosen time zone', () => {
  assert.equal(dayStart('2026-12-22', 'UTC').toISOString(), '2026-12-22T00:00:00.000Z');
  assert.equal(dayStart('2026-12-22', 'Asia/Karachi').toISOString(), '2026-12-21T19:00:00.000Z');
  assert.equal(dayStart('2026-07-01', 'America/New_York').toISOString(), '2026-07-01T04:00:00.000Z');

  const r = resolveRange({ tz: 'Asia/Karachi' }, new Date('2026-12-22T20:30:00Z')); // already the 23rd in Karachi
  assert.deepEqual([r.from, r.to], ['2026-12-17', '2026-12-23']);
  assert.equal(r.end.toISOString(), '2026-12-23T19:00:00.000Z');

  const swapped = resolveRange({ tz: 'UTC', from: '2026-12-10', to: '2026-12-01' });
  assert.deepEqual([swapped.from, swapped.to], ['2026-12-01', '2026-12-10']);
});
