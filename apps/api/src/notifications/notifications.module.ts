import { Global, Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { SlackService } from './slack.service';

/** Global so any module (outreach, autopilot...) can send notifications. */
@Global()
@Module({ controllers: [NotificationsController], providers: [NotificationsService, SlackService], exports: [NotificationsService, SlackService] })
export class NotificationsModule {}
