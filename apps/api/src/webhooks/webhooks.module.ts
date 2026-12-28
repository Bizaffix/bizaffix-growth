import { Body, Controller, Delete, Get, Global, Headers, HttpCode, Injectable, Module, NotFoundException, Param, Patch, Post, Query, UnauthorizedException } from '@nestjs/common';
import { BullModule, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { LEAD_STAGES } from '@bizaffix/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser, CurrentUser, Public, Roles } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';
import { LeadsModule } from '../leads/leads.module';
import { LeadsService } from '../leads/leads.service';
import { IntelModule } from '../intel/intel.module';
import { IntelService } from '../intel/intel.service';
import { CreateLeadSchema } from '../leads/leads.schemas';
import { CompassLeadSchema, InboundLead, InboundLeadSchema, compassToInbound, inboundToLead, sourceLabel } from '../leads/inbound';
import { NotificationsService } from '../notifications/notifications.service';
import { bookingConfig } from '../booking/booking.utils';
import { WEBHOOKS_QUEUE, WebhooksService } from './webhooks.service';

/* ---------------- Delivery worker ---------------- */

@Processor(WEBHOOKS_QUEUE, { concurrency: 5 })
@Injectable()
export class WebhooksProcessor extends WorkerHost {
  constructor(private readonly webhooks: WebhooksService) {
    super();
  }
  process(job: Job<{ deliveryId: string }>) {
    const attempt = job.attemptsMade + 1;
    return this.webhooks.deliver(job.data.deliveryId, attempt, attempt >= (job.opts.attempts ?? 1));
  }
}

/* ---------------- API keys ---------------- */

const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

@Injectable()
export class ApiKeysService {
  constructor(private readonly prisma: PrismaService) {}

  list(organizationId: string) {
    return this.prisma.apiKey.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, prefix: true, createdAt: true, lastUsedAt: true, revokedAt: true },
    });
  }

  /** The full key is returned once; only its hash is stored. */
  async create(user: AuthUser, name: string) {
    const key = `biz_${randomBytes(24).toString('base64url')}`;
    const row = await this.prisma.apiKey.create({
      data: { organizationId: user.organizationId, name, prefix: key.slice(0, 10), keyHash: hashKey(key), createdById: user.userId },
    });
    return { id: row.id, key };
  }

  async revoke(organizationId: string, id: string) {
    const { count } = await this.prisma.apiKey.updateMany({ where: { id, organizationId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!count) throw new NotFoundException('API key not found');
    return { revoked: true };
  }

  /** Resolves "x-api-key" / "Authorization: Bearer biz_..." to the acting user of the organization. */
  async authenticate(header: string | undefined): Promise<AuthUser> {
    const key = header?.replace(/^Bearer\s+/i, '').trim();
    if (!key?.startsWith('biz_')) throw new UnauthorizedException('Send your API key in the x-api-key header');
    const row = await this.prisma.apiKey.findUnique({ where: { keyHash: hashKey(key) } });
    if (!row || row.revokedAt) throw new UnauthorizedException('Invalid or revoked API key');
    await this.prisma.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
    // Leads created through the API are owned by whoever created the key (falls back to the first admin).
    const owner =
      (row.createdById && (await this.prisma.membership.findFirst({ where: { userId: row.createdById, organizationId: row.organizationId } }))) ||
      (await this.prisma.membership.findFirst({ where: { organizationId: row.organizationId, role: 'ADMIN' }, orderBy: { id: 'asc' } }));
    if (!owner) throw new UnauthorizedException('The organization has no members');
    return { userId: owner.userId, organizationId: row.organizationId, role: 'SALES' };
  }
}

/* ---------------- Settings (logged-in admins) ---------------- */

const EndpointSchema = z.object({
  url: z.url().max(1000),
  description: z.string().trim().max(200).nullable().optional(),
  events: z.array(z.string().max(60)).min(1).max(30),
});
const EndpointPatchSchema = EndpointSchema.partial().extend({ enabled: z.boolean().optional() });

@Controller('integrations')
export class IntegrationsController {
  constructor(
    private readonly webhooks: WebhooksService,
    private readonly keys: ApiKeysService,
  ) {}

  @Get('webhooks')
  list(@CurrentUser() user: AuthUser) {
    return this.webhooks.list(user.organizationId);
  }

  @Roles('ADMIN')
  @Post('webhooks')
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(EndpointSchema)) body: z.infer<typeof EndpointSchema>) {
    return this.webhooks.create(user.organizationId, user.userId, body);
  }

  @Roles('ADMIN')
  @Patch('webhooks/:id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body(new ZodPipe(EndpointPatchSchema)) body: z.infer<typeof EndpointPatchSchema>) {
    return this.webhooks.update(user.organizationId, id, body);
  }

  @Roles('ADMIN')
  @Delete('webhooks/:id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.webhooks.remove(user.organizationId, id);
  }

  @Roles('ADMIN')
  @Post('webhooks/:id/test')
  @HttpCode(200)
  test(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.webhooks.test(user.organizationId, id);
  }

  @Roles('ADMIN')
  @Get('webhooks/:id/secret')
  secret(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.webhooks.revealSecret(user.organizationId, id);
  }

  @Get('api-keys')
  keysList(@CurrentUser() user: AuthUser) {
    return this.keys.list(user.organizationId);
  }

  @Roles('ADMIN')
  @Post('api-keys')
  keysCreate(@CurrentUser() user: AuthUser, @Body(new ZodPipe(z.object({ name: z.string().trim().min(1).max(80) }))) body: { name: string }) {
    return this.keys.create(user, body.name);
  }

  @Roles('ADMIN')
  @Delete('api-keys/:id')
  keysRevoke(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.keys.revoke(user.organizationId, id);
  }
}

/* ---------------- Public API for n8n / other tools (API key) ---------------- */

const ApiLeadSchema = CreateLeadSchema.extend({ source: z.string().max(50).default('api') });
const ListSchema = z.object({
  stage: z.enum(LEAD_STAGES).optional(),
  updatedSince: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

@Public()
@Controller('v1')
export class PublicApiController {
  constructor(
    private readonly keys: ApiKeysService,
    private readonly leads: LeadsService,
    private readonly intel: IntelService,
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Connection test for n8n credentials. */
  @Get('me')
  async me(@Headers('x-api-key') key?: string, @Headers('authorization') auth?: string) {
    const user = await this.keys.authenticate(key ?? auth);
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: user.organizationId }, select: { id: true, name: true } });
    return { ok: true, organization: org };
  }

  /** Create a lead (website form, n8n flow, sheet row...). Research, audit and scoring start automatically. */
  @Post('leads')
  async createLead(@Body(new ZodPipe(ApiLeadSchema)) body: z.infer<typeof ApiLeadSchema>, @Headers('x-api-key') key?: string, @Headers('authorization') auth?: string) {
    const user = await this.keys.authenticate(key ?? auth);
    // A company that already has an open lead returns 409 with that leadId.
    const lead = await this.leads.create(user, body);
    await this.intel.enqueue(
      lead.company.website
        ? { kind: 'research', organizationId: user.organizationId, leadId: lead.id, thenQualify: true }
        : { kind: 'qualify', organizationId: user.organizationId, leadId: lead.id },
    );
    return { id: lead.id, stage: lead.stage, company: lead.company.name, url: `${bookingConfig().publicWebUrl}/leads/${lead.id}` };
  }

  /** An enquiry from the website's contact forms. The same person or company writing again joins their open lead. */
  @Post('inbound/form')
  async inboundForm(@Body(new ZodPipe(InboundLeadSchema)) body: InboundLead, @Headers('x-api-key') key?: string, @Headers('authorization') auth?: string) {
    return this.inbound(await this.keys.authenticate(key ?? auth), body);
  }

  /** The Compass service's lead webhook (its LEAD_WEBHOOK_URL). It can't send headers, so the API key may be in the address: ?key=biz_... */
  @Post('inbound/compass')
  async inboundCompass(
    @Body(new ZodPipe(CompassLeadSchema)) body: z.infer<typeof CompassLeadSchema>,
    @Query('key') queryKey?: string,
    @Headers('x-api-key') key?: string,
    @Headers('authorization') auth?: string,
  ) {
    return this.inbound(await this.keys.authenticate(key ?? auth ?? queryKey), compassToInbound(body));
  }

  private async inbound(user: AuthUser, body: InboundLead) {
    const input = inboundToLead(body);
    const label = sourceLabel(body.source);
    const { leadId, merged } = await this.leads.createOrMerge(user, input, { label, consentSource: `Wrote to us through ${label} on ${new Date().toISOString().slice(0, 10)}` });
    if (!merged) {
      await this.intel.enqueue(
        input.company.website
          ? { kind: 'research', organizationId: user.organizationId, leadId, thenQualify: true }
          : { kind: 'qualify', organizationId: user.organizationId, leadId },
      );
    }
    await this.notifications.notify({
      organizationId: user.organizationId,
      type: 'autopilot',
      title: merged ? `${label}: ${body.name} wrote again` : `New lead from ${label}: ${input.company.name}`,
      body: merged ? `${body.name} wrote again; it was added to their existing lead.` : `${body.name} (${input.contact?.email}) got in touch. The agents are researching and scoring it.`,
      url: `/leads/${leadId}`,
    });
    return { id: leadId, merged, url: `${bookingConfig().publicWebUrl}/leads/${leadId}` };
  }

  /** List leads, e.g. for an n8n schedule ("leads updated since the last run"). */
  @Get('leads')
  async listLeads(@Query(new ZodPipe(ListSchema)) q: z.infer<typeof ListSchema>, @Headers('x-api-key') key?: string, @Headers('authorization') auth?: string) {
    const user = await this.keys.authenticate(key ?? auth);
    const items = await this.prisma.lead.findMany({
      where: { organizationId: user.organizationId, ...(q.stage && { stage: q.stage }), ...(q.updatedSince && { updatedAt: { gte: new Date(q.updatedSince) } }) },
      orderBy: { updatedAt: 'desc' },
      take: q.limit,
      select: {
        id: true,
        stage: true,
        priority: true,
        score: true,
        createdAt: true,
        updatedAt: true,
        company: { select: { name: true, website: true, industry: true, city: true, country: true, phone: true } },
      },
    });
    return { items: items.map((l) => ({ ...l, url: `${bookingConfig().publicWebUrl}/leads/${l.id}` })) };
  }
}

/** Global so any module can emit webhook events. */
@Global()
@Module({
  imports: [BullModule.registerQueue({ name: WEBHOOKS_QUEUE })],
  controllers: [IntegrationsController],
  providers: [WebhooksService, WebhooksProcessor, ApiKeysService],
  exports: [WebhooksService, ApiKeysService],
})
export class WebhooksModule {}

/** /api/v1: API-key endpoints for n8n and other tools. */
@Module({ imports: [LeadsModule, IntelModule], controllers: [PublicApiController] })
export class PublicApiModule {}
