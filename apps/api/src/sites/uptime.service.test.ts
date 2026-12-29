import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UptimeService } from './uptime.service';
import type { UptimeResult } from './uptime.check';

const ok: UptimeResult = { ok: true, slow: false, statusCode: 200, responseMs: 100, errorKind: null, error: null, sslExpiresAt: null };
const bad: UptimeResult = { ...ok, ok: false, statusCode: 503, errorKind: 'HTTP_5XX', error: 'HTTP 503' };

/** The service with an in-memory site, scripted probe results and recorded alerts. */
function setup(results: UptimeResult[], over: Record<string, unknown> = {}, slackFails = false) {
  const site: Record<string, unknown> = {
    id: 's1', organizationId: 'o1', name: 'Shop', url: 'https://shop.test/', keyword: null, uptimeEnabled: true, uptimeIntervalMin: 1,
    uptimeStatus: 'UP', consecutiveFailures: 0, lastAlertAt: null, sslExpiresAt: null, sslWarnedAt: null, ...over,
  };
  const incidents: Record<string, unknown>[] = [];
  const alerts = { whatsapp: [] as { title: string; lines: string[] }[], bell: [] as string[] };
  let probes = 0;
  const prisma = {
    monitoredSite: {
      findUnique: async () => ({ ...site }),
      update: async ({ data }: { data: object }) => Object.assign(site, data),
    },
    uptimeCheck: { create: async () => ({}) },
    uptimeIncident: {
      create: async ({ data }: { data: object }) => incidents.push({ id: 'i1', ...data }),
      findFirst: async () => incidents.find((i) => !i.resolvedAt) ?? null,
      update: async ({ data }: { data: object }) => Object.assign(incidents[0], data),
    },
  };
  class TestService extends UptimeService {
    protected override confirmAfterMs = 5;
    protected override probe = async () => results[Math.min(probes++, results.length - 1)];
  }
  const service = new TestService(
    prisma as never,
    { notify: async (n: { title: string }) => void alerts.bell.push(n.title) } as never,
    { emit: async () => undefined } as never,
    { send: async () => { if (slackFails) throw new Error('slack down'); return true; } } as never,
    { send: async (_org: string, a: { title: string; lines: string[] }) => alerts.whatsapp.push(a) } as never,
  );
  return { service, site, incidents, alerts, probes: () => probes };
}

test('a single blip sends nothing', async () => {
  const t = setup([bad, ok]);
  assert.equal((await t.service.checkSite({ id: 's1' })).status, 'UP');
  assert.equal(t.probes(), 2);
  assert.equal(t.incidents.length, 0);
  assert.equal(t.alerts.whatsapp.length, 0);
});

test('two failures open one incident and alert once, even with simultaneous checks', async () => {
  const t = setup([bad]);
  await Promise.all([t.service.checkSite({ id: 's1' }), t.service.checkSite({ id: 's1' })]);
  assert.equal(t.site.uptimeStatus, 'DOWN');
  await t.service.checkSite({ id: 's1' }); // still down: no second alert within the hour
  assert.equal(t.incidents.length, 1);
  assert.equal(t.alerts.whatsapp.length, 1);
  assert.match(t.alerts.whatsapp[0].title, /Shop is DOWN/);
  assert.equal(t.probes(), 3);
});

test('recovery closes the incident and sends one "back up" alert', async () => {
  const t = setup([bad, bad, ok]);
  await t.service.checkSite({ id: 's1' });
  await t.service.checkSite({ id: 's1' });
  assert.ok(t.incidents[0].resolvedAt);
  assert.match(t.alerts.whatsapp[1].title, /back UP/);
});

test('one failing channel does not stop the others', async () => {
  const t = setup([bad], {}, true);
  await t.service.checkSite({ id: 's1' });
  assert.equal(t.alerts.whatsapp.length, 1);
  assert.equal(t.alerts.bell.length, 1);
  assert.equal(t.site.uptimeStatus, 'DOWN');
});

test('a slow site goes to the bell but not WhatsApp', async () => {
  const t = setup([{ ...ok, slow: true, responseMs: 7000 }]);
  await t.service.checkSite({ id: 's1' });
  assert.equal(t.alerts.bell.length, 1);
  assert.equal(t.alerts.whatsapp.length, 0);
});

test('a 1-minute site is due again before the next one-minute tick', async () => {
  const t = setup([ok]);
  const before = Date.now();
  await t.service.checkSite({ id: 's1' });
  assert.ok((t.site.nextUptimeAt as Date).getTime() < before + 60_000);
});
