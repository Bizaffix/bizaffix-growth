import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import yauzl from 'yauzl';
import { parse } from 'csv-parse';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '../generated/prisma/client';
import { CsvRecord, Location, ProviderData, locationFromCsv, providerFromCsv } from './npi.mapper';
import { GeocoderService } from './geocoder.service';

/**
 * Automatic discovery of newly registered providers. CMS publishes every NPI created or changed
 * during the week as a free "weekly incremental" file (about 6 MB zipped, ~10,000 new NPIs).
 * We check for a new file every few hours and import:
 *  - NPIs registered in the last NEW_WINDOW_DAYS (new providers), and
 *  - changes and deactivations for NPIs we already hold.
 */
const BASE = process.env.NPPES_FILES_URL ?? 'https://download.cms.gov/nppes/';
const CHECK_EVERY_MS = 6 * 3_600_000;
const FIRST_CHECK_DELAY_MS = 60_000;
/** A run still "running" after this long is assumed dead (container restarted) and retried. */
const STALE_RUN_MS = 3 * 3_600_000;
const NEW_WINDOW_DAYS = 180;
const BATCH = 500;

export const WEEKLY_FILE_RE = /NPPES_Data_Dissemination_\d{6}_\d{6}_Weekly_V2\.zip/g;

/** Weekly file names linked from the CMS downloads page, oldest first. */
export function weeklyFileNames(html: string): string[] {
  return [...new Set(html.match(WEEKLY_FILE_RE) ?? [])].sort((a, b) => weekKey(a).localeCompare(weekKey(b)));
}
/** "NPPES_Data_Dissemination_120726_121326_Weekly_V2.zip" -> "261207" (sortable YYMMDD of the week start). */
function weekKey(name: string) {
  const m = /_(\d{2})(\d{2})(\d{2})_\d{6}_Weekly/.exec(name);
  return m ? `${m[3]}${m[1]}${m[2]}` : name;
}

@Injectable()
export class NppesFeedService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NppesFeedService.name);
  private timers: NodeJS.Timeout[] = [];
  private checking: Promise<unknown> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly geocoder: GeocoderService,
  ) {}

  onModuleInit() {
    if (process.env.NPI_FEED_ENABLED === 'false') return;
    this.timers.push(setTimeout(() => void this.check(), FIRST_CHECK_DELAY_MS).unref());
    this.timers.push(setInterval(() => void this.check(), CHECK_EVERY_MS).unref());
    // Resume geocoding left over from before a restart.
    this.geocoder.kick();
  }

  onModuleDestroy() {
    this.timers.forEach(clearTimeout);
  }

  /** Imports any weekly file not imported yet. Safe to call at any time; concurrent calls share one run. */
  check(): Promise<unknown> {
    this.checking ??= this.checkNow()
      .catch((e) => this.logger.error(`NPPES weekly check failed: ${(e as Error).message}`))
      .finally(() => (this.checking = null));
    return this.checking;
  }

  get busy() {
    return this.checking !== null;
  }

  private async checkNow() {
    const res = await fetch(`${BASE}NPI_Files.html`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`downloads page returned ${res.status}`);
    const files = weeklyFileNames(await res.text());
    if (!files.length) throw new Error('no weekly file linked on the downloads page');
    const done = await this.prisma.npiFeedRun.findMany({ where: { fileName: { in: files }, status: 'done' }, select: { fileName: true } });
    // A file that keeps failing must not hold back the newer ones: log it and move on.
    for (const f of files.filter((f) => !done.some((d) => d.fileName === f))) {
      await this.importFile(f).catch((e) => this.logger.error(`NPPES import of ${f} failed: ${(e as Error).message}`));
    }
  }

  /** Claims the file (one importer at a time, even across containers), then imports it. */
  private async importFile(fileName: string) {
    const run = await this.claim(fileName);
    if (!run) return;
    const dir = await mkdtemp(join(tmpdir(), 'nppes-'));
    try {
      const zipPath = join(dir, fileName);
      const res = await fetch(`${BASE}${fileName}`, { signal: AbortSignal.timeout(15 * 60_000) });
      if (!res.ok || !res.body) throw new Error(`download returned ${res.status}`);
      await pipeline(Readable.fromWeb(res.body as WebReadableStream), createWriteStream(zipPath));

      const counts = await this.importZip(zipPath, run.id);
      await this.prisma.npiFeedRun.update({ where: { id: run.id }, data: { status: 'done', ...counts, error: null, finishedAt: new Date() } });
      this.logger.log(`Imported ${fileName}: ${counts.newProviders} new providers, ${counts.updated} updated (${counts.rowsRead} rows)`);
      this.geocoder.kick();
    } catch (e) {
      await this.prisma.npiFeedRun.update({ where: { id: run.id }, data: { status: 'failed', error: (e as Error).message.slice(0, 1000), finishedAt: new Date() } });
      throw e;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async claim(fileName: string) {
    try {
      return await this.prisma.npiFeedRun.create({ data: { fileName, status: 'running' } });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
    }
    // Retry a failed run, or one that died mid-import.
    const { count } = await this.prisma.npiFeedRun.updateMany({
      where: { fileName, OR: [{ status: 'failed' }, { status: 'running', startedAt: { lt: new Date(Date.now() - STALE_RUN_MS) } }] },
      data: { status: 'running', startedAt: new Date(), error: null, finishedAt: null },
    });
    return count ? this.prisma.npiFeedRun.findUnique({ where: { fileName } }) : null;
  }

  private async importZip(zipPath: string, runId: string) {
    const zip = await openZip(zipPath);
    try {
      const entries = await listEntries(zip);
      const main = entries.find((e) => /^npidata_pfile_.*\.csv$/i.test(e.fileName) && !/fileheader/i.test(e.fileName));
      const pl = entries.find((e) => /^pl_pfile_.*\.csv$/i.test(e.fileName) && !/fileheader/i.test(e.fileName));
      if (!main) throw new Error('npidata file missing from the zip');

      // Secondary practice locations, keyed by NPI (small file).
      const locations = new Map<string, Location[]>();
      if (pl) {
        for await (const row of csvRows(await openEntry(zip, pl))) {
          const l = locationFromCsv(row);
          if (l) locations.set(l.npi, [...(locations.get(l.npi) ?? []), l.location]);
        }
      }

      const cutoff = new Date(Date.now() - NEW_WINDOW_DAYS * 86_400_000);
      const counts = { rowsRead: 0, newProviders: 0, updated: 0 };
      let batch: { provider: ProviderData | null; npi: string; deactivatedAt: Date | null }[] = [];
      const flush = async () => {
        const r = await this.saveBatch(batch, cutoff);
        counts.newProviders += r.created;
        counts.updated += r.updated;
        batch = [];
        await this.prisma.npiFeedRun.update({ where: { id: runId }, data: counts });
      };
      for await (const row of csvRows(await openEntry(zip, main))) {
        counts.rowsRead++;
        const npi = (row['NPI'] ?? '').trim();
        if (!npi) continue;
        const provider = providerFromCsv(row, locations.get(npi));
        const d = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((row['NPI Deactivation Date'] ?? '').trim());
        batch.push({ npi, provider, deactivatedAt: provider ? provider.deactivatedAt : d ? new Date(Date.UTC(+d[3], +d[1] - 1, +d[2])) : null });
        if (batch.length >= BATCH) await flush();
      }
      if (batch.length) await flush();
      return counts;
    } finally {
      zip.close();
    }
  }

  private async saveBatch(batch: { provider: ProviderData | null; npi: string; deactivatedAt: Date | null }[], cutoff: Date) {
    const existing = await this.prisma.npiProvider.findMany({
      where: { npi: { in: batch.map((b) => b.npi) } },
      select: { npi: true, address1: true, city: true, state: true, postalCode: true },
    });
    const known = new Map(existing.map((e) => [e.npi, e]));

    const fresh = batch.filter((b) => b.provider && !known.has(b.npi) && b.provider.enumeratedAt >= cutoff);
    const { count: created } = fresh.length
      ? await this.prisma.npiProvider.createMany({ data: fresh.map((b) => toRow(b.provider!, 'nppes_weekly')), skipDuplicates: true })
      : { count: 0 };

    const changes = batch.filter((b) => known.has(b.npi));
    for (const b of changes) {
      const before = known.get(b.npi)!;
      if (!b.provider) {
        await this.prisma.npiProvider.update({ where: { npi: b.npi }, data: { deactivatedAt: b.deactivatedAt } });
        continue;
      }
      const { npi: _npi, ...data } = toRow(b.provider, 'nppes_weekly');
      const moved = (['address1', 'city', 'state', 'postalCode'] as const).some((k) => (before[k] ?? null) !== (b.provider![k] ?? null));
      // Keep the original source; only re-geocode when the practice address changed.
      const { source: _s, ...update } = data;
      await this.prisma.npiProvider.update({
        where: { npi: b.npi },
        data: { ...update, ...(moved ? { latitude: null, longitude: null, geocodeStatus: null } : {}) },
      });
    }
    return { created, updated: changes.length };
  }
}

/** ProviderData -> Prisma create input. */
export function toRow(p: ProviderData, source: string): Prisma.NpiProviderCreateManyInput {
  return {
    ...p,
    taxonomies: p.taxonomies as unknown as Prisma.InputJsonValue,
    otherLocations: p.otherLocations as unknown as Prisma.InputJsonValue,
    source,
  };
}

/* ---------------- zip + csv streaming helpers ---------------- */

function openZip(path: string) {
  return new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (err, zip) => (err ? reject(err) : resolve(zip))),
  );
}

function listEntries(zip: yauzl.ZipFile) {
  return new Promise<yauzl.Entry[]>((resolve, reject) => {
    const entries: yauzl.Entry[] = [];
    zip.on('entry', (e: yauzl.Entry) => {
      entries.push(e);
      zip.readEntry();
    });
    zip.once('end', () => resolve(entries));
    zip.once('error', reject);
    zip.readEntry();
  });
}

function openEntry(zip: yauzl.ZipFile, entry: yauzl.Entry) {
  return new Promise<Readable>((resolve, reject) => zip.openReadStream(entry, (err, s) => (err ? reject(err) : resolve(s))));
}

/** Streams CSV records keyed by header name. */
export function csvRows(input: Readable): AsyncIterable<CsvRecord> {
  return input.pipe(parse({ columns: true, bom: true, relax_column_count: true, relax_quotes: true, skip_empty_lines: true }));
}
