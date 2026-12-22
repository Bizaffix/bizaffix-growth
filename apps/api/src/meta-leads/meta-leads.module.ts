import { Module } from '@nestjs/common';
import { LeadsModule } from '../leads/leads.module';
import { IntelModule } from '../intel/intel.module';
import { AuditModule } from '../audit/audit.module';
import { OutreachModule } from '../outreach/outreach.module';
import { MetaLeadsController } from './meta-leads.controller';
import { MetaLeadsService } from './meta-leads.service';
import { MetaGraphClient } from './meta-graph.client';

/** Meta Lead Ads: Facebook and Instagram lead forms feed the CRM through Meta's official webhook. */
@Module({
  imports: [LeadsModule, IntelModule, AuditModule, OutreachModule],
  controllers: [MetaLeadsController],
  providers: [MetaLeadsService, MetaGraphClient],
})
export class MetaLeadsModule {}
