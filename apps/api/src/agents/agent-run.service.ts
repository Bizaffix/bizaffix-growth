import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Wraps every agent execution in an AgentRun record (input, output, error, timing).
 * This is the audit trail the platform needs before agents act on their own.
 */
@Injectable()
export class AgentRunService {
  constructor(private readonly prisma: PrismaService) {}

  async run<T>(organizationId: string, agent: string, input: object, fn: () => Promise<T>): Promise<T> {
    const run = await this.prisma.agentRun.create({
      data: { organizationId, agent, input: input as object },
    });
    try {
      const output = await fn();
      await this.prisma.agentRun.update({
        where: { id: run.id },
        data: { status: 'SUCCEEDED', output: (output ?? null) as object, finishedAt: new Date() },
      });
      return output;
    } catch (error) {
      await this.prisma.agentRun.update({
        where: { id: run.id },
        data: { status: 'FAILED', error: String((error as Error)?.message ?? error), finishedAt: new Date() },
      });
      throw error;
    }
  }

  list(organizationId: string, agent?: string) {
    return this.prisma.agentRun.findMany({
      where: { organizationId, ...(agent ? { agent } : {}) },
      orderBy: { startedAt: 'desc' },
      take: 100,
      select: { id: true, agent: true, status: true, error: true, startedAt: true, finishedAt: true },
    });
  }
}
