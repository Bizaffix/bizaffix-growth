import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { AuthUser, CurrentUser, Roles } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';
import { NOTIFICATION_TYPES, NotificationsService } from './notifications.service';
import { SlackService } from './slack.service';
import { MAX_ALERT_NUMBERS, WhatsAppAlertsService } from './whatsapp-alerts.service';

const SlackSchema = z.object({ webhookUrl: z.string().max(500).nullable().optional(), dailySummary: z.boolean().optional() });
const WhatsAppSchema = z.object({
  numbers: z.array(z.string().max(40)).max(MAX_ALERT_NUMBERS).optional(),
  template: z.string().max(512).optional(),
  language: z.string().max(10).optional(),
});

const SubscriptionSchema = z.object({
  endpoint: z.url().max(2000),
  keys: z.object({ p256dh: z.string().min(10).max(500), auth: z.string().min(5).max(200) }),
});
const EndpointSchema = z.object({ endpoint: z.url().max(2000) });
const PrefsSchema = z.object(Object.fromEntries(NOTIFICATION_TYPES.map((t) => [t, z.boolean().optional()])));

@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly slack: SlackService,
    private readonly whatsapp: WhatsAppAlertsService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.notifications.list(user.userId, user.organizationId);
  }

  @Post('read-all')
  @HttpCode(200)
  readAll(@CurrentUser() user: AuthUser) {
    return this.notifications.markRead(user.userId);
  }

  @Post(':id/read')
  @HttpCode(200)
  read(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.notifications.markRead(user.userId, id);
  }

  /** VAPID public key the browser needs to subscribe (null = push not configured). */
  @Get('push-key')
  pushKey() {
    return { publicKey: this.notifications.publicKey };
  }

  @Post('subscriptions')
  subscribe(@CurrentUser() user: AuthUser, @Body(new ZodPipe(SubscriptionSchema)) body: z.infer<typeof SubscriptionSchema>, @Headers('user-agent') ua?: string) {
    return this.notifications.subscribe(user.userId, body, ua);
  }

  @Post('subscriptions/remove')
  @HttpCode(200)
  unsubscribe(@CurrentUser() user: AuthUser, @Body(new ZodPipe(EndpointSchema)) body: z.infer<typeof EndpointSchema>) {
    return this.notifications.unsubscribe(user.userId, body.endpoint);
  }

  @Get('prefs')
  prefs(@CurrentUser() user: AuthUser) {
    return this.notifications.prefs(user.userId);
  }

  @Put('prefs')
  setPrefs(@CurrentUser() user: AuthUser, @Body(new ZodPipe(PrefsSchema)) body: Record<string, boolean | undefined>) {
    return this.notifications.setPrefs(user.userId, body);
  }

  /* ---------------- Slack ---------------- */

  @Get('slack')
  slackSettings(@CurrentUser() user: AuthUser) {
    return this.slack.settings(user.organizationId);
  }

  @Roles('ADMIN')
  @Put('slack')
  setSlack(@CurrentUser() user: AuthUser, @Body(new ZodPipe(SlackSchema)) body: z.infer<typeof SlackSchema>) {
    return this.slack.update(user.organizationId, body);
  }

  @Roles('ADMIN', 'SALES')
  @Post('slack/test')
  @HttpCode(200)
  slackTest(@CurrentUser() user: AuthUser) {
    return this.slack.test(user.organizationId);
  }

  /* ---------------- WhatsApp ---------------- */

  /** Only admins see the full phone numbers. */
  @Get('whatsapp')
  whatsappSettings(@CurrentUser() user: AuthUser) {
    return this.whatsapp.settings(user.organizationId, user.role !== 'ADMIN');
  }

  @Roles('ADMIN')
  @Put('whatsapp')
  setWhatsapp(@CurrentUser() user: AuthUser, @Body(new ZodPipe(WhatsAppSchema)) body: z.infer<typeof WhatsAppSchema>) {
    return this.whatsapp.update(user.organizationId, body);
  }

  @Roles('ADMIN', 'SALES')
  @Post('whatsapp/test')
  @HttpCode(200)
  whatsappTest(@CurrentUser() user: AuthUser) {
    return this.whatsapp.test(user.organizationId);
  }

  @Post('test')
  @HttpCode(200)
  async test(@CurrentUser() user: AuthUser) {
    await this.notifications.notify({
      organizationId: user.organizationId,
      userIds: [user.userId],
      type: 'test',
      title: 'Notifications are working',
      body: 'You will be notified about replies, emails to approve, Autopilot results and problems.',
      url: '/outreach',
    });
    return { sent: true };
  }
}
