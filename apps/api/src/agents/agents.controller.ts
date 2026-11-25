import { Controller, Get, Query } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../auth/decorators';
import { AgentRunService } from './agent-run.service';

@Controller('agents')
export class AgentsController {
  constructor(private readonly runs: AgentRunService) {}

  @Get('runs')
  list(@CurrentUser() user: AuthUser, @Query('agent') agent?: string) {
    return this.runs.list(user.organizationId, agent);
  }
}
