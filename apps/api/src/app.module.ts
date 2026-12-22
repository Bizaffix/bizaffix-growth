import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { BullModule } from '@nestjs/bullmq';
import IORedis from 'ioredis';
import { PrismaModule } from './prisma/prisma.module';
import { MailModule } from './mail/mail.module';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { RolesGuard } from './auth/roles.guard';
import { LeadsModule } from './leads/leads.module';
import { AuditModule } from './audit/audit.module';
import { LlmModule } from './llm/llm.module';
import { AgentsModule } from './agents/agents.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { HealthController } from './health.controller';
import { IntelModule } from './intel/intel.module';
import { DiscoveryModule } from './discovery/discovery.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { TeamModule } from './team/team.module';
import { OutreachModule } from './outreach/outreach.module';
import { AutopilotModule } from './autopilot/autopilot.module';
import { NotificationsModule } from './notifications/notifications.module';
import { SitesModule } from './sites/sites.module';
import { NpiModule } from './npi/npi.module';
import { BookingModule } from './booking/booking.module';
import { PublicApiModule, WebhooksModule } from './webhooks/webhooks.module';
import { MetaLeadsModule } from './meta-leads/meta-leads.module';
import { TrackingModule } from './tracking/tracking.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    BullModule.forRootAsync({
      useFactory: () => ({
        // BullMQ requires maxRetriesPerRequest: null for blocking worker connections.
        connection: new IORedis(process.env.REDIS_URL ?? 'redis://localhost:6379', { maxRetriesPerRequest: null }),
      }),
    }),
    PrismaModule,
    MailModule,
    AuthModule,
    LlmModule,
    AgentsModule,
    NotificationsModule,
    WebhooksModule,
    LeadsModule,
    AuditModule,
    DashboardModule,
    IntelModule,
    DiscoveryModule,
    AnalyticsModule,
    TeamModule,
    OutreachModule,
    AutopilotModule,
    SitesModule,
    BookingModule,
    MetaLeadsModule,
    TrackingModule,
    PublicApiModule,
    NpiModule,
  ],
  controllers: [HealthController],
  providers: [
    // Every route requires a valid JWT unless marked @Public(); then role checks run.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
