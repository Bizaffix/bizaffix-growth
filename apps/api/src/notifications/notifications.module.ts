import { Global, Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { SlackService } from './slack.service';
import { WhatsAppAlertsService } from './whatsapp-alerts.service';
import { WhatsAppClient } from '../outreach/whatsapp.client';

/** Global so any module (outreach, autopilot...) can send notifications. */
@Global()
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, SlackService, WhatsAppClient, WhatsAppAlertsService],
  exports: [NotificationsService, SlackService, WhatsAppClient, WhatsAppAlertsService],
})
export class NotificationsModule {}
