import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { INTEL_QUEUE, IntelJob } from './intel.constants';

/** Entry point other modules use to trigger research/qualification in the background. */
@Injectable()
export class IntelService {
  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(INTEL_QUEUE) private readonly queue: Queue<IntelJob>,
  ) {}

  async enqueue(job: IntelJob) {
    const exists = await this.prisma.lead.count({ where: { id: job.leadId, organizationId: job.organizationId } });
    if (!exists) throw new NotFoundException('Lead not found');
    await this.queue.add(job.kind, job, {
      attempts: 2,
      backoff: { type: 'exponential', delay: 15_000 },
      removeOnComplete: 1000,
      removeOnFail: 1000,
    });
    return { queued: true };
  }
}
