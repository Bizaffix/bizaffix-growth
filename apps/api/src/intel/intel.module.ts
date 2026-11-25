import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { INTEL_QUEUE } from './intel.constants';
import { IntelController } from './intel.controller';
import { IntelProcessor } from './intel.processor';
import { IntelService } from './intel.service';
import { QualificationService } from './qualification.service';
import { ResearchService } from './research.service';

@Module({
  imports: [BullModule.registerQueue({ name: INTEL_QUEUE })],
  controllers: [IntelController],
  providers: [IntelService, IntelProcessor, ResearchService, QualificationService],
  exports: [IntelService],
})
export class IntelModule {}
