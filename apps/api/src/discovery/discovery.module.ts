import { Module } from '@nestjs/common';
import { LeadsModule } from '../leads/leads.module';
import { IntelModule } from '../intel/intel.module';
import { AuditModule } from '../audit/audit.module';
import { DiscoveryController } from './discovery.controller';
import { DiscoveryService } from './discovery.service';
import { PlacesClient } from './places.client';
import { OsmClient } from './osm.client';

@Module({
  imports: [LeadsModule, IntelModule, AuditModule],
  controllers: [DiscoveryController],
  providers: [DiscoveryService, PlacesClient, OsmClient],
  exports: [DiscoveryService],
})
export class DiscoveryModule {}
