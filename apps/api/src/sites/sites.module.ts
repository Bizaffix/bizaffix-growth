import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Injectable, Logger, Module, NotFoundException, OnModuleInit, Param, Post, Put } from '@nestjs/common';
import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { z } from 'zod';
import { UptimeService } from './uptime.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser, CurrentUser, Roles } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';
import { normalizeUrl } from '../common/url';
import { AuditModule } from '../audit/audit.module';
import { AuditService } from '../audit/audit.service';
import { assertPublicUrl, BlockedUrlError } from '../audit/checks/safe-fetch';
import { outreachConfig } from '../outreach/outreach.config';
import { nextDailyRun } from '../autopilot/autopilot.schedule';
import { Prisma } from '../generated/prisma/client';

const SiteSchema = z.object({
  url: z.string().trim().min(3).max(500),
  name: z.string().trim().max(120).optional(),
  enabled: z.boolean().default(true),
  runHour: z.number().int().min(0).max(23).default(7),
  uptimeEnabled: z.boolean().default(true),
  uptimeIntervalMin: z.union([z.literal(1), z.literal(2), z.literal(5), z.literal(10), z.literal(15), z.literal(30), z.literal(60)]).default(5),
  keyword: z.string().trim().max(120).nullable().optional(),
});
type SiteInput = z.infer<typeof SiteSchema>;

const SITES_QUEUE = 'site-monitor';

/** My Websites: sites we look after, checked by the Website Audit Agent every day. */
@Injectable()
export class SitesService {
  private readonly logger = new Logger(SitesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audits: AuditService,
    private readonly uptime: UptimeService,
  ) {}

  async list(orgId: string) {
    const sites = await this.prisma.monitoredSite.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'asc' } });
    return Promise.all(
      sites.map(async (s) => {
        const history = await this.prisma.websiteAudit.findMany({
          where: { monitoredSiteId: s.id },
          orderBy: { createdAt: 'desc' },
          take: 30,
          select: { id: true, status: true, overallScore: true, createdAt: true, error: true },
        });
        const latest = await this.prisma.websiteAudit.findFirst({
          where: { monitoredSiteId: s.id, status: 'COMPLETED' },
          orderBy: { createdAt: 'desc' },
          select: { id: true, overallScore: true, scores: true, comparison: true, aiSummary: true, completedAt: true },
        });
        return {
          ...s,
          latest,
          history: history.reverse(),
          running: history.some((h) => h.status === 'QUEUED' || h.status === 'RUNNING'),
          uptime: await this.uptime.stats(s.id),
        };
      }),
    );
  }

  private async cleanUrl(input: string) {
    try {
      const url = normalizeUrl(input);
      await assertPublicUrl(url);
      return url.origin + (url.pathname === '/' ? '/' : url.pathname);
    } catch (e) {
      throw new BadRequestException(e instanceof BlockedUrlError ? e.message : 'Enter a valid, publicly reachable website URL');
    }
  }

  async create(user: AuthUser, input: SiteInput) {
    const url = await this.cleanUrl(input.url);
    try {
      const site = await this.prisma.monitoredSite.create({
        data: {
          organizationId: user.organizationId,
          url,
          name: input.name || new URL(url).hostname.replace(/^www\./, ''),
          enabled: input.enabled,
          runHour: input.runHour,
          // First check right away, then daily at the chosen hour.
          nextRunAt: input.enabled ? nextDailyRun(input.runHour, outreachConfig().timezone) : null,
          uptimeEnabled: input.uptimeEnabled,
          uptimeIntervalMin: input.uptimeIntervalMin,
          keyword: input.keyword || null,
          nextUptimeAt: new Date(),
          createdById: user.userId,
        },
      });
      if (site.enabled) await this.check(site);
      if (site.uptimeEnabled) void this.uptime.checkSite(site).catch(() => undefined);
      return site;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('This website is already being monitored');
      throw e;
    }
  }

  async update(user: AuthUser, id: string, input: SiteInput) {
    const s = await this.own(user.organizationId, id);
    const url = await this.cleanUrl(input.url);
    const reschedule = input.enabled && (!s.enabled || s.runHour !== input.runHour || !s.nextRunAt);
    return this.prisma.monitoredSite.update({
      where: { id },
      data: {
        url,
        name: input.name || s.name,
        enabled: input.enabled,
        runHour: input.runHour,
        nextRunAt: !input.enabled ? null : reschedule ? nextDailyRun(input.runHour, outreachConfig().timezone) : s.nextRunAt,
        uptimeEnabled: input.uptimeEnabled,
        uptimeIntervalMin: input.uptimeIntervalMin,
        keyword: input.keyword === undefined ? s.keyword : input.keyword || null,
        // Settings changed or monitoring turned on: check again right away.
        ...(input.uptimeEnabled && (!s.uptimeEnabled || s.uptimeIntervalMin !== input.uptimeIntervalMin || s.keyword !== (input.keyword ?? s.keyword) || s.url !== url)
          ? { nextUptimeAt: new Date() }
          : {}),
        ...(!input.uptimeEnabled ? { uptimeStatus: 'UNKNOWN', consecutiveFailures: 0 } : {}),
      },
    });
  }

  uptimeNow(user: AuthUser, id: string) {
    return this.uptime.checkNow(user.organizationId, id);
  }

  async remove(orgId: string, id: string) {
    await this.own(orgId, id);
    await this.prisma.monitoredSite.delete({ where: { id } }); // its daily audits are deleted with it
    return { deleted: true };
  }

  async runNow(user: AuthUser, id: string) {
    const s = await this.own(user.organizationId, id);
    const busy = await this.prisma.websiteAudit.count({ where: { monitoredSiteId: id, status: { in: ['QUEUED', 'RUNNING'] } } });
    if (busy) throw new ConflictException('A check is already running for this website');
    return this.check(s);
  }

  private async own(orgId: string, id: string) {
    const s = await this.prisma.monitoredSite.findFirst({ where: { id, organizationId: orgId } });
    if (!s) throw new NotFoundException('Website not found');
    return s;
  }

  private async check(site: { id: string; organizationId: string; url: string; createdById: string | null }) {
    await this.prisma.monitoredSite.update({ where: { id: site.id }, data: { lastRunAt: new Date() } });
    return this.audits.createForSite(site);
  }

  /** Every few minutes: start the daily check for sites that are due. */
  async tick() {
    const due = await this.prisma.monitoredSite.findMany({ where: { enabled: true, nextRunAt: { lte: new Date() } } });
    for (const s of due) {
      const { count } = await this.prisma.monitoredSite.updateMany({
        where: { id: s.id, nextRunAt: s.nextRunAt },
        data: { nextRunAt: nextDailyRun(s.runHour, outreachConfig().timezone) },
      });
      if (count) await this.check(s).catch((e) => this.logger.error(`Daily check for ${s.url} failed to start: ${(e as Error).message}`));
    }
  }
}

@Controller('sites')
export class SitesController {
  constructor(private readonly sites: SitesService) {}

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    return { timezone: outreachConfig().timezone, sites: await this.sites.list(user.organizationId) };
  }

  @Roles('ADMIN', 'SALES')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(SiteSchema)) body: SiteInput) {
    return this.sites.create(user, body);
  }

  @Roles('ADMIN', 'SALES')
  @Put(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body(new ZodPipe(SiteSchema)) body: SiteInput) {
    return this.sites.update(user, id, body);
  }

  @Roles('ADMIN', 'SALES')
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.sites.remove(user.organizationId, id);
  }

  @Roles('ADMIN', 'SALES')
  @Post(':id/run')
  run(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.sites.runNow(user, id);
  }

  /** Immediate uptime probe (returns the result: status, response time, exact fault). */
  @Roles('ADMIN', 'SALES')
  @Post(':id/uptime-check')
  uptimeCheck(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.sites.uptimeNow(user, id);
  }
}

@Processor(SITES_QUEUE, { concurrency: 1 })
@Injectable()
export class SitesProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly sites: SitesService,
    private readonly uptime: UptimeService,
    @InjectQueue(SITES_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  async onModuleInit() {
    await this.queue.upsertJobScheduler('site-monitor-tick', { every: 5 * 60_000 }, { name: 'tick', data: {}, opts: { removeOnComplete: 50, removeOnFail: 50 } });
    // Uptime: every minute; each site is checked at its own interval.
    await this.queue.upsertJobScheduler('site-uptime-tick', { every: 60_000 }, { name: 'uptime', data: {}, opts: { removeOnComplete: 50, removeOnFail: 50 } });
  }

  process(job: Job) {
    return job.name === 'uptime' ? this.uptime.tick() : this.sites.tick();
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: SITES_QUEUE }), AuditModule],
  controllers: [SitesController],
  providers: [SitesService, SitesProcessor, UptimeService],
})
export class SitesModule {}
