import { Body, Controller, Delete, Get, Param, Post, Put } from '@nestjs/common';
import { AuthUser, CurrentUser, Roles } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';
import { outreachConfig } from '../outreach/outreach.config';
import { AutopilotService, RuleInput, RuleSchema } from './autopilot.service';

@Controller('autopilot')
export class AutopilotController {
  constructor(private readonly autopilot: AutopilotService) {}

  @Get('rules')
  async list(@CurrentUser() user: AuthUser) {
    return { timezone: outreachConfig().timezone, rules: await this.autopilot.list(user.organizationId) };
  }

  @Roles('ADMIN', 'SALES')
  @Post('rules')
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(RuleSchema)) body: RuleInput) {
    return this.autopilot.create(user, body);
  }

  @Roles('ADMIN', 'SALES')
  @Put('rules/:id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body(new ZodPipe(RuleSchema)) body: RuleInput) {
    return this.autopilot.update(user, id, body);
  }

  @Roles('ADMIN', 'SALES')
  @Delete('rules/:id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.autopilot.remove(user.organizationId, id);
  }

  @Roles('ADMIN', 'SALES')
  @Post('rules/:id/run')
  run(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.autopilot.runNow(user, id);
  }
}
