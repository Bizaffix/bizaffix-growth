import { Logger, OnModuleInit } from '@nestjs/common';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { OUTREACH_QUEUE, OutreachJob } from './outreach.constants';
import { OutreachEngine } from './engine.service';
import { InboxService } from './inbox.service';

/** Background worker: the minute "tick" (prepare + send), the inbox reader, and per-lead preparation. */
@Processor(OUTREACH_QUEUE, { concurrency: 3 })
export class OutreachProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(OutreachProcessor.name);

  constructor(
    private readonly engine: OutreachEngine,
    private readonly inbox: InboxService,
    @InjectQueue(OUTREACH_QUEUE) private readonly queue: Queue<OutreachJob>,
  ) {
    super();
  }

  async onModuleInit() {
    // Idempotent: re-running on every start just updates the schedules.
    await this.queue.upsertJobScheduler('outreach-tick', { every: 60_000 }, { name: 'tick', data: { kind: 'tick' }, opts: { removeOnComplete: 50, removeOnFail: 50 } });
    await this.queue.upsertJobScheduler('outreach-inbox', { every: 120_000 }, { name: 'inbox', data: { kind: 'inbox' }, opts: { removeOnComplete: 50, removeOnFail: 50 } });
  }

  async process(job: Job<OutreachJob>) {
    const d = job.data;
    switch (d.kind) {
      case 'tick':
        return this.engine.tick();
      case 'inbox':
        return this.inbox.sync().catch((e: Error) => ({ error: e.message }));
      case 'prepare':
        return this.engine.prepare(d.enrollmentId);
      default:
        this.logger.warn(`Unknown outreach job ${(d as { kind?: string }).kind}`);
    }
  }
}
