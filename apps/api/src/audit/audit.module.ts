import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { AUDIT_QUEUE } from './audit.constants';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';
import { AuditProcessor } from './audit.processor';
import { LeadsModule } from '../leads/leads.module';
import { IntelModule } from '../intel/intel.module';

@Module({
  imports: [BullModule.registerQueue({ name: AUDIT_QUEUE }), LeadsModule, IntelModule],
  controllers: [AuditController],
  providers: [AuditService, AuditProcessor],
  exports: [AuditService],
})
export class AuditModule {}
