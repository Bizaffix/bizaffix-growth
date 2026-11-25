import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuthUser, CurrentUser, Roles } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';
import { LeadsService } from './leads.service';
import { IntelService } from '../intel/intel.service';
import { CreateLeadSchema, ListLeadsSchema, NoteSchema, UpdateLeadSchema } from './leads.schemas';

@Controller('leads')
export class LeadsController {
  constructor(
    private readonly leads: LeadsService,
    private readonly intel: IntelService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query(new ZodPipe(ListLeadsSchema)) q: z.infer<typeof ListLeadsSchema>) {
    return this.leads.list(user.organizationId, q);
  }

  @Get('pipeline')
  pipeline(@CurrentUser() user: AuthUser) {
    return this.leads.pipeline(user.organizationId);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.leads.get(user.organizationId, id);
  }

  @Roles('ADMIN', 'SALES')
  @Post()
  async create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(CreateLeadSchema)) body: z.infer<typeof CreateLeadSchema>) {
    const lead = await this.leads.create(user, body);
    // Background: research the website (if any), then score the lead.
    await this.intel.enqueue(
      lead.company.website
        ? { kind: 'research', organizationId: user.organizationId, leadId: lead.id, thenQualify: true }
        : { kind: 'qualify', organizationId: user.organizationId, leadId: lead.id },
    );
    return lead;
  }

  @Roles('ADMIN', 'SALES')
  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodPipe(UpdateLeadSchema)) body: z.infer<typeof UpdateLeadSchema>,
  ) {
    return this.leads.update(user, id, body);
  }

  @Roles('ADMIN', 'SALES')
  @Post(':id/notes')
  addNote(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body(new ZodPipe(NoteSchema)) body: { content: string }) {
    return this.leads.addNote(user, id, body.content);
  }

  @Roles('ADMIN')
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.leads.remove(user.organizationId, id);
  }
}
