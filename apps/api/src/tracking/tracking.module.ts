import { Body, Controller, Get, Headers, HttpCode, Injectable, Module, OnModuleInit, Param, Post, Query, Res } from '@nestjs/common';
import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { createHash } from 'node:crypto';
import type { Response } from 'express';
import { z } from 'zod';
import { AuthUser, CurrentUser, Public, Roles } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';
import { ApiKeysService } from '../webhooks/webhooks.module';
import { anonymousId, parseUserAgent, TrackSchema, type TrackBody, type TrackJob } from './tracking.logic';
import { DATASETS, FilterSchema, TRACKING_QUEUE, TrackingService, type Filters } from './tracking.service';

/* ---------------- Worker: writes visits to the database ---------------- */

// One at a time, so two batches from the same visitor cannot both create the session.
@Processor(TRACKING_QUEUE, { concurrency: 1 })
@Injectable()
export class TrackingProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly tracking: TrackingService,
    @InjectQueue(TRACKING_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  async onModuleInit() {
    await this.queue.upsertJobScheduler('tracking-cleanup', { every: 24 * 3_600_000 }, { name: 'cleanup', data: {}, opts: { removeOnComplete: 10, removeOnFail: 10 } });
  }

  process(job: Job<TrackJob>) {
    return job.name === 'cleanup' ? this.tracking.cleanup() : this.tracking.ingest(job.data);
  }
}

/* ---------------- Ingest: called by the website's server with an API key ---------------- */

@Public()
@Controller('v1')
export class TrackIngestController {
  /** API key header → organization, remembered for a minute so each batch does not cost three queries. */
  private readonly known = new Map<string, { organizationId: string; until: number }>();

  constructor(
    private readonly keys: ApiKeysService,
    private readonly tracking: TrackingService,
    @InjectQueue(TRACKING_QUEUE) private readonly queue: Queue,
  ) {}

  private async organization(header: string | undefined): Promise<string> {
    const cacheKey = createHash('sha256').update(header ?? '').digest('hex');
    const hit = this.known.get(cacheKey);
    if (hit && hit.until > Date.now()) return hit.organizationId;
    const { organizationId } = await this.keys.authenticate(header);
    if (this.known.size > 200) this.known.clear();
    this.known.set(cacheKey, { organizationId, until: Date.now() + 60_000 });
    return organizationId;
  }

  @Post('track')
  @HttpCode(202)
  async track(@Body(new ZodPipe(TrackSchema)) body: TrackBody, @Headers('x-api-key') key?: string, @Headers('authorization') auth?: string) {
    const organizationId = await this.organization(key ?? auth);
    const place = await this.tracking.locate(body.ip);
    // Without a session id the visitor has not consented to storage: recognise them for one day only.
    const anonymous = !body.sid;
    const salt = process.env.TRACKING_SALT ?? process.env.JWT_SECRET ?? '';
    const job: TrackJob = {
      organizationId,
      clientId: body.sid ?? anonymousId(salt, body.ip ?? '', body.ua),
      visitorId: anonymous ? null : (body.vid ?? null),
      anonymous,
      host: body.host ?? null,
      ...parseUserAgent(body.ua),
      ...place,
      receivedAt: Date.now(),
      events: body.events,
    };
    await this.queue.add('batch', job, { attempts: 3, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: true, removeOnFail: 500 });
    return { accepted: body.events.length };
  }
}

/* ---------------- Dashboard: logged-in admins only ---------------- */

const ListSchema = FilterSchema.extend({ offset: z.coerce.number().int().min(0).max(100_000).default(0) });
const ExportSchema = FilterSchema.extend({ dataset: z.enum(DATASETS) });

@Roles('ADMIN')
@Controller('tracking')
export class TrackingController {
  constructor(private readonly tracking: TrackingService) {}

  @Get('report')
  report(@CurrentUser() user: AuthUser, @Query(new ZodPipe(FilterSchema)) f: Filters) {
    return this.tracking.report(user.organizationId, f);
  }

  @Get('live')
  live(@CurrentUser() user: AuthUser) {
    return this.tracking.live(user.organizationId);
  }

  @Get('errors')
  errors(@CurrentUser() user: AuthUser, @Query(new ZodPipe(FilterSchema)) f: Filters) {
    return this.tracking.errors(user.organizationId, f);
  }

  @Get('sessions')
  sessions(@CurrentUser() user: AuthUser, @Query(new ZodPipe(ListSchema)) q: z.infer<typeof ListSchema>) {
    const { offset, ...f } = q;
    return this.tracking.sessionList(user.organizationId, f, offset);
  }

  @Get('visitors')
  visitors(@CurrentUser() user: AuthUser, @Query(new ZodPipe(ListSchema)) q: z.infer<typeof ListSchema>) {
    const { offset, ...f } = q;
    return this.tracking.visitorList(user.organizationId, f, offset);
  }

  @Get('sessions/:id')
  session(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.tracking.session(user.organizationId, id);
  }

  @Get('export.csv')
  async export(@CurrentUser() user: AuthUser, @Query(new ZodPipe(ExportSchema)) q: z.infer<typeof ExportSchema>, @Res() res: Response) {
    const { dataset, ...f } = q;
    const csv = await this.tracking.exportCsv(user.organizationId, f, dataset);
    res
      .status(200)
      .set({ 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="website-${dataset}.csv"`, 'cache-control': 'no-store' })
      .send('\uFEFF' + csv);
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: TRACKING_QUEUE })],
  controllers: [TrackIngestController, TrackingController],
  providers: [TrackingService, TrackingProcessor],
})
export class TrackingModule {}
