import { Module } from '@nestjs/common';
import { LeadsModule } from '../leads/leads.module';
import { IntelModule } from '../intel/intel.module';
import { NpiController } from './npi.controller';
import { NpiService } from './npi.service';
import { NppesClient } from './nppes.client';
import { NppesFeedService } from './nppes-feed.service';
import { GeocoderService } from './geocoder.service';

@Module({
  imports: [LeadsModule, IntelModule],
  controllers: [NpiController],
  providers: [NpiService, NppesClient, NppesFeedService, GeocoderService],
})
export class NpiModule {}
