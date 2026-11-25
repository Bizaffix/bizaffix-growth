import { Global, Module } from '@nestjs/common';
import { AgentRunService } from './agent-run.service';
import { AgentsController } from './agents.controller';

@Global()
@Module({ controllers: [AgentsController], providers: [AgentRunService], exports: [AgentRunService] })
export class AgentsModule {}
