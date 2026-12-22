import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SlackService } from '../notifications/slack.service';
import { bookingConfig } from '../booking/booking.utils';
import { checkUptime, UptimeResult } from './uptime.check';
import { WebhooksService } from '../webhooks/webhooks.service';

/** A site is DOWN after this many failed checks in a row (avoids alerts for a single blip). */
const FAILURES_FOR_DOWN = 2;
const REMIND_EVERY_MS = 60 * 60_000;
const SSL_WARN_DAYS = 14;
const KEEP_CHECKS_DAYS = 30;

type Site = NonNullable<Awaited<ReturnType<PrismaService['monitoredSite']['findUnique']>>>;

const fmtDuration = (ms: number) => {
  const m = Math.round(ms / 60_000);
  if (m < 1) return 'less than a minute';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
};

/**
 * Uptime monitoring: probes each site every few minutes, opens an incident after repeated failures,
 * explains the exact fault, and alerts on Slack + the bell/push. Also sends a recovery message and
 * SSL-expiry warnings.
 */
@Injectable()
export class UptimeService {
  private readonly logger = new Logger(UptimeService.name);
  private running = false;
  private lastPrune = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly webhooks: WebhooksService,
    private readonly slack: SlackService,
  ) {}

  /** Every minute: check the sites that are due (5 at a time). */
  async tick() {
    if (this.running) return { skipped: 'previous run still going' };
    this.running = true;
    try {
      const due = await this.prisma.monitoredSite.findMany({
        where: { uptimeEnabled: true, OR: [{ nextUptimeAt: null }, { nextUptimeAt: { lte: new Date() } }] },
        orderBy: { nextUptimeAt: 'asc' },
        take: 50,
      });
      for (let i = 0; i < due.length; i += 5) {
        await Promise.all(due.slice(i, i + 5).map((s) => this.checkSite(s).catch((e) => this.logger.error(`Uptime check ${s.url} failed: ${(e as Error).message}`))));
      }
      if (Date.now() - this.lastPrune > 3_600_000) {
        this.lastPrune = Date.now();
        await this.prisma.uptimeCheck.deleteMany({ where: { checkedAt: { lt: new Date(Date.now() - KEEP_CHECKS_DAYS * 86_400_000) } } });
      }
      return { checked: due.length };
    } finally {
      this.running = false;
    }
  }

  /** "Check now" button: runs a probe immediately and returns the result. */
  async checkNow(organizationId: string, siteId: string) {
    const site = await this.prisma.monitoredSite.findFirst({ where: { id: siteId, organizationId } });
    if (!site) throw new NotFoundException('Website not found');
    return this.checkSite(site);
  }

  async checkSite(site: Site): Promise<UptimeResult & { status: string }> {
    const r = await checkUptime(site.url, site.keyword);
    const now = new Date();
    await this.prisma.uptimeCheck.create({
      data: { siteId: site.id, checkedAt: now, ok: r.ok, statusCode: r.statusCode, responseMs: r.responseMs, errorKind: r.errorKind, error: r.error },
    });

    const failures = r.ok ? 0 : site.consecutiveFailures + 1;
    let status: string;
    if (r.ok) status = r.slow ? 'SLOW' : 'UP';
    else if (failures >= FAILURES_FOR_DOWN || site.uptimeStatus === 'DOWN') status = 'DOWN';
    else status = site.uptimeStatus; // first failure: keep the previous status until a re-check confirms it
    // After a first failure, re-check in 1 minute to confirm quickly.
    const nextMin = !r.ok && failures < FAILURES_FOR_DOWN ? 1 : site.uptimeIntervalMin;
    let lastAlertAt = site.lastAlertAt;
    let sslWarnedAt = site.sslWarnedAt;

    if (status === 'DOWN' && site.uptimeStatus !== 'DOWN') {
      await this.prisma.uptimeIncident.create({ data: { siteId: site.id, startedAt: now, errorKind: r.errorKind ?? 'UNKNOWN', cause: r.error ?? 'Unknown error' } });
      await this.alertDown(site, r, now);
      lastAlertAt = now;
    } else if (status === 'DOWN' && site.uptimeStatus === 'DOWN' && (!site.lastAlertAt || now.getTime() - site.lastAlertAt.getTime() > REMIND_EVERY_MS)) {
      const open = await this.prisma.uptimeIncident.findFirst({ where: { siteId: site.id, resolvedAt: null }, orderBy: { startedAt: 'desc' } });
      await this.alertDown(site, r, open?.startedAt ?? now, true);
      lastAlertAt = now;
    } else if (r.ok && site.uptimeStatus === 'DOWN') {
      const open = await this.prisma.uptimeIncident.findFirst({ where: { siteId: site.id, resolvedAt: null }, orderBy: { startedAt: 'desc' } });
      if (open) await this.prisma.uptimeIncident.update({ where: { id: open.id }, data: { resolvedAt: now } });
      await this.alertUp(site, r, open?.startedAt ?? null, now);
      lastAlertAt = null;
    } else if (status === 'SLOW' && site.uptimeStatus === 'UP') {
      await this.send(site, 'monitor', `🟠 ${site.name} is slow`, [`Responding in ${((r.responseMs ?? 0) / 1000).toFixed(1)}s (normally under 5s). Visitors may leave before it loads.`]);
    }

    // SSL certificate expiring soon (warn at most every 3 days).
    if (r.sslExpiresAt) {
      const days = Math.floor((r.sslExpiresAt.getTime() - now.getTime()) / 86_400_000);
      if (days <= SSL_WARN_DAYS && (!site.sslWarnedAt || now.getTime() - site.sslWarnedAt.getTime() > 3 * 86_400_000)) {
        await this.send(site, 'monitor', days < 0 ? `🔴 ${site.name}: SSL certificate has EXPIRED` : `⚠️ ${site.name}: SSL certificate expires in ${days} day${days === 1 ? '' : 's'}`, [
          `Expiry date: ${r.sslExpiresAt.toUTCString()}. Renew it (or check auto-renewal in your hosting panel) before browsers show a security warning.`,
        ], 'website.ssl_expiring', { sslExpiresAt: r.sslExpiresAt.toISOString(), daysLeft: days });
        sslWarnedAt = now;
      }
    }

    await this.prisma.monitoredSite.update({
      where: { id: site.id },
      data: {
        uptimeStatus: status,
        consecutiveFailures: failures,
        lastCheckAt: now,
        lastStatusCode: r.statusCode,
        lastResponseMs: r.responseMs,
        lastError: r.error,
        lastAlertAt,
        sslExpiresAt: r.sslExpiresAt ?? site.sslExpiresAt,
        sslWarnedAt,
        nextUptimeAt: new Date(now.getTime() + nextMin * 60_000),
      },
    });
    return { ...r, status };
  }

  private async alertDown(site: Site, r: UptimeResult, since: Date, reminder = false) {
    const title = reminder ? `🔴 ${site.name} is STILL DOWN (${fmtDuration(Date.now() - since.getTime())})` : `🔴 ${site.name} is DOWN`;
    await this.send(site, 'problem', title, [
      `*Fault:* ${r.error ?? 'Unknown error'}`,
      `*Since:* ${since.toUTCString()}${r.statusCode ? ` · *HTTP status:* ${r.statusCode}` : ''}`,
      `*Site:* ${site.url}`,
    ], 'website.down', { fault: r.error, errorKind: r.errorKind, statusCode: r.statusCode, since: since.toISOString(), reminder });
  }

  private async alertUp(site: Site, r: UptimeResult, since: Date | null, now: Date) {
    await this.send(site, 'monitor', `✅ ${site.name} is back UP`, [
      since ? `Down for ${fmtDuration(now.getTime() - since.getTime())}.` : 'The site is responding again.',
      `Responding in ${((r.responseMs ?? 0) / 1000).toFixed(1)}s with HTTP ${r.statusCode ?? '—'}.`,
    ], 'website.up', { downSince: since?.toISOString() ?? null, downtimeMinutes: since ? Math.round((now.getTime() - since.getTime()) / 60_000) : null, responseMs: r.responseMs, statusCode: r.statusCode });
  }

  /** Slack (if connected) + in-app bell/push. */
  private async send(site: Site, type: 'problem' | 'monitor', title: string, lines: string[], event?: 'website.down' | 'website.up' | 'website.ssl_expiring', extra: Record<string, unknown> = {}) {
    if (event) {
      await this.webhooks.emit(site.organizationId, event, { site: { id: site.id, name: site.name, url: site.url }, title, details: lines.map((l) => l.replace(/\*/g, '')), ...extra });
    }
    const appUrl = `${bookingConfig().publicWebUrl}/sites?site=${site.id}`;
    await this.slack.send(site.organizationId, {
      text: title,
      title,
      lines,
      buttons: [
        { text: 'Open website', url: site.url },
        { text: 'View in Bizaffix', url: appUrl },
      ],
    });
    await this.notifications.notify({
      organizationId: site.organizationId,
      type,
      title,
      body: lines.map((l) => l.replace(/\*/g, '')).join(' · ').slice(0, 300),
      url: `/sites?site=${site.id}`,
    });
  }

  /** Uptime numbers for the My Websites page. */
  async stats(siteId: string) {
    const now = Date.now();
    const [last24, last7d, recent, incidents] = await Promise.all([
      this.prisma.uptimeCheck.findMany({ where: { siteId, checkedAt: { gte: new Date(now - 86_400_000) } }, select: { ok: true, responseMs: true } }),
      this.prisma.uptimeCheck.groupBy({ by: ['ok'], where: { siteId, checkedAt: { gte: new Date(now - 7 * 86_400_000) } }, _count: { _all: true } }),
      this.prisma.uptimeCheck.findMany({ where: { siteId }, orderBy: { checkedAt: 'desc' }, take: 60, select: { checkedAt: true, ok: true, responseMs: true, errorKind: true } }),
      this.prisma.uptimeIncident.findMany({ where: { siteId }, orderBy: { startedAt: 'desc' }, take: 5 }),
    ]);
    const pct = (ok: number, total: number) => (total ? Math.round((ok / total) * 10_000) / 100 : null);
    const ok7 = last7d.find((g) => g.ok)?._count._all ?? 0;
    const total7 = last7d.reduce((a, g) => a + g._count._all, 0);
    const okMs = last24.filter((c) => c.ok && c.responseMs != null).map((c) => c.responseMs!);
    return {
      uptime24h: pct(last24.filter((c) => c.ok).length, last24.length),
      uptime7d: pct(ok7, total7),
      avgResponseMs24h: okMs.length ? Math.round(okMs.reduce((a, b) => a + b, 0) / okMs.length) : null,
      recent: recent.reverse(),
      incidents,
    };
  }
}
