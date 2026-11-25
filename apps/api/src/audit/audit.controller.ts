import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { AuthUser, CurrentUser, Roles } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';
import { AuditService } from './audit.service';

const CreateAuditSchema = z.object({
  url: z.string().trim().min(3).max(2000),
  leadId: z.string().optional(),
});

@Controller('audits')
export class AuditController {
  constructor(private readonly audits: AuditService) {}

  @Roles('ADMIN', 'SALES')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(CreateAuditSchema)) body: z.infer<typeof CreateAuditSchema>) {
    return this.audits.create(user, body);
  }

  @Roles('ADMIN', 'SALES')
  @Post(':id/convert-to-lead')
  convert(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.audits.convertToLead(user, id);
  }

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.audits.list(user.organizationId);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.audits.get(user.organizationId, id);
  }
}
