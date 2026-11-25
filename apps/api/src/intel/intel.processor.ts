import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { AgentRunService } from '../agents/agent-run.service';
import { INTEL_QUEUE, IntelJob } from './intel.constants';
import { ResearchService } from './research.service';
import { QualificationService } from './qualification.service';

@Processor(INTEL_QUEUE, { concurrency: 4 })
export class IntelProcessor extends WorkerHost {
  constructor(
    private readonly research: ResearchService,
    private readonly qualification: QualificationService,
    private readonly agentRuns: AgentRunService,
  ) {
    super();
  }

  async process(job: Job<IntelJob>) {
    const d = job.data;
    if (d.kind === 'research') {
      try {
        await this.agentRuns.run(d.organizationId, 'company-research', { leadId: d.leadId }, () =>
          this.research.research(d.organizationId, d.leadId).then((r) => ({ generatedBy: r.generatedBy, pages: r.pagesAnalyzed.length })),
        );
      } finally {
        // Qualify even if research failed — scoring works on whatever data exists.
        if (d.thenQualify) await this.qualify(d.organizationId, d.leadId);
      }
      return;
    }
    return this.qualify(d.organizationId, d.leadId);
  }

  private qualify(organizationId: string, leadId: string) {
    return this.agentRuns.run(organizationId, 'lead-qualification', { leadId }, () =>
      this.qualification.qualify(organizationId, leadId),
    );
  }
}
