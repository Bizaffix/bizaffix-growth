import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { AuthUser, CurrentUser } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';
import { NOTIFICATION_TYPES, NotificationsService } from './notifications.service';

const SubscriptionSchema = z.object({
  endpoint: z.url().max(2000),
  keys: z.object({ p256dh: z.string().min(10).max(500), auth: z.string().min(5).max(200) }),
});
const EndpointSchema = z.object({ endpoint: z.url().max(2000) });
const PrefsSchema = z.object(Object.fromEntries(NOTIFICATION_TYPES.map((t) => [t, z.boolean().optional()])));

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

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
