import { Module } from '@nestjs/common';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { GoogleOAuthService } from './google-oauth.service';

@Module({ controllers: [AnalyticsController], providers: [AnalyticsService, GoogleOAuthService] })
export class AnalyticsModule {}
