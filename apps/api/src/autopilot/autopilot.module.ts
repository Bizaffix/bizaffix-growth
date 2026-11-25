import { Injectable, Module, OnModuleInit } from '@nestjs/common';
import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { DiscoveryModule } from '../discovery/discovery.module';
import { OutreachModule } from '../outreach/outreach.module';
import { AutopilotController } from './autopilot.controller';
import { AutopilotService } from './autopilot.service';

const AUTOPILOT_QUEUE = 'autopilot';

/** Every 5 minutes: run rules that are due and enroll leads whose agents have finished. */
@Processor(AUTOPILOT_QUEUE, { concurrency: 1 })
@Injectable()
export class AutopilotProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly autopilot: AutopilotService,
    @InjectQueue(AUTOPILOT_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  async onModuleInit() {
    await this.queue.upsertJobScheduler('autopilot-tick', { every: 5 * 60_000 }, { name: 'tick', data: {}, opts: { removeOnComplete: 50, removeOnFail: 50 } });
  }

  process() {
    return this.autopilot.tick();
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: AUTOPILOT_QUEUE }), DiscoveryModule, OutreachModule],
  controllers: [AutopilotController],
  providers: [AutopilotService, AutopilotProcessor],
})
export class AutopilotModule {}
