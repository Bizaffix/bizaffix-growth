import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import * as webpush from 'web-push';
import { PrismaService } from '../prisma/prisma.service';

export const NOTIFICATION_TYPES = ['reply', 'meeting', 'approval', 'autopilot', 'monitor', 'problem'] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number] | 'test';
export type NotificationPrefs = Record<(typeof NOTIFICATION_TYPES)[number], boolean>;
export const DEFAULT_PREFS: NotificationPrefs = { reply: true, meeting: true, approval: true, autopilot: true, monitor: true, problem: true };

export interface NotifyInput {
  organizationId: string;
  type: NotificationType;
  title: string;
  body: string;
  url?: string;
  /** Send to these users. Otherwise: the lead's owner (if `leadId`), else every Admin and Sales member. */
  userIds?: string[];
  leadId?: string | null;
}

/**
 * Notifications: stored for the in-app bell and pushed to subscribed browsers (Web Push / VAPID).
 * Push is best-effort; a failed push never breaks the action that triggered it.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly pushReady: boolean;

  constructor(private readonly prisma: PrismaService) {
    const pub = process.env.VAPID_PUBLIC_KEY;
    const priv = process.env.VAPID_PRIVATE_KEY;
    this.pushReady = !!(pub && priv);
    if (this.pushReady) {
      webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'https://bizaffix.com', pub!, priv!);
    } else {
      this.logger.warn('VAPID keys missing: push notifications are off (in-app notifications still work)');
    }
  }

  get publicKey(): string | null {
    return this.pushReady ? process.env.VAPID_PUBLIC_KEY! : null;
  }

  /** Creates notifications for the recipients and pushes them. Never throws. */
  async notify(input: NotifyInput): Promise<void> {
    try {
      const userIds = await this.recipients(input);
      if (!userIds.length) return;
      await this.prisma.notification.createMany({
        data: userIds.map((userId) => ({
          organizationId: input.organizationId,
          userId,
          type: input.type,
          title: input.title.slice(0, 200),
          body: input.body.slice(0, 1000),
          url: input.url,
        })),
      });
      await this.push(userIds, input);
    } catch (e) {
      this.logger.warn(`Notification failed: ${(e as Error).message}`);
    }
  }

  private async recipients(input: NotifyInput): Promise<string[]> {
    if (input.userIds?.length) return input.userIds;
    if (input.leadId) {
      const lead = await this.prisma.lead.findUnique({ where: { id: input.leadId }, select: { ownerId: true } });
      if (lead?.ownerId) {
        const member = await this.prisma.membership.count({ where: { userId: lead.ownerId, organizationId: input.organizationId } });
        if (member) return [lead.ownerId];
      }
    }
    const members = await this.prisma.membership.findMany({
      where: { organizationId: input.organizationId, role: { in: ['ADMIN', 'SALES'] } },
      select: { userId: true },
    });
    return members.map((m) => m.userId);
  }

  private async push(userIds: string[], input: NotifyInput) {
    if (!this.pushReady) return;
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, notificationPrefs: true, pushSubscriptions: true },
    });
    const payload = JSON.stringify({ title: input.title, body: input.body, url: input.url ?? '/', tag: input.type });
    for (const u of users) {
      const prefs = { ...DEFAULT_PREFS, ...((u.notificationPrefs as Partial<NotificationPrefs> | null) ?? {}) };
      if (input.type !== 'test' && !prefs[input.type]) continue;
      for (const s of u.pushSubscriptions) {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 24 * 3600, urgency: input.type === 'reply' ? 'high' : 'normal' });
          await this.prisma.pushSubscription.update({ where: { id: s.id }, data: { lastPushAt: new Date() } });
        } catch (e) {
          const status = (e as { statusCode?: number }).statusCode;
          // 404/410: the browser unsubscribed or the subscription expired.
          if (status === 404 || status === 410) await this.prisma.pushSubscription.delete({ where: { id: s.id } }).catch(() => undefined);
          else this.logger.warn(`Push to ${new URL(s.endpoint).host} failed: ${status ?? (e as Error).message}`);
        }
      }
    }
  }

  /* ---------------- API helpers ---------------- */

  async list(userId: string, organizationId: string) {
    const [items, unread] = await Promise.all([
      this.prisma.notification.findMany({ where: { userId, organizationId }, orderBy: { createdAt: 'desc' }, take: 50 }),
      this.prisma.notification.count({ where: { userId, organizationId, readAt: null } }),
    ]);
    return { items, unread };
  }

  async markRead(userId: string, id?: string) {
    if (id) {
      const { count } = await this.prisma.notification.updateMany({ where: { id, userId, readAt: null }, data: { readAt: new Date() } });
      if (!count && !(await this.prisma.notification.count({ where: { id, userId } }))) throw new NotFoundException();
    } else {
      await this.prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: new Date() } });
    }
    return { ok: true };
  }

  async subscribe(userId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, userAgent?: string) {
    await this.prisma.pushSubscription.upsert({
      where: { endpoint: sub.endpoint },
      create: { userId, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent: userAgent?.slice(0, 300) },
      update: { userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent: userAgent?.slice(0, 300) },
    });
    return { subscribed: true };
  }

  async unsubscribe(userId: string, endpoint: string) {
    await this.prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });
    return { subscribed: false };
  }

  async prefs(userId: string) {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { notificationPrefs: true, _count: { select: { pushSubscriptions: true } } } });
    return { prefs: { ...DEFAULT_PREFS, ...((u?.notificationPrefs as Partial<NotificationPrefs> | null) ?? {}) }, devices: u?._count.pushSubscriptions ?? 0, pushAvailable: this.pushReady };
  }

  async setPrefs(userId: string, prefs: Partial<NotificationPrefs>) {
    const current = (await this.prefs(userId)).prefs;
    await this.prisma.user.update({ where: { id: userId }, data: { notificationPrefs: { ...current, ...prefs } } });
    return this.prefs(userId);
  }
}
