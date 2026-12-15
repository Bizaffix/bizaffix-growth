import { Injectable, Logger } from '@nestjs/common';
import { parse } from 'csv-parse/sync';
import { US_STATE_CODES } from '@bizaffix/shared';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Puts providers on the map with the free US Census Bureau batch geocoder (no key, up to 10,000
 * addresses per request; we send 1,000). Runs in the background after each import.
 */
const CENSUS_URL = process.env.CENSUS_GEOCODER_URL ?? 'https://geocoding.geo.census.gov/geocoder/locations/addressbatch';
const BATCH = 1000;
const RETRY_MS = 15 * 60_000;
const STATES = new Set<string>(US_STATE_CODES);

export interface GeocodeInput {
  npi: string;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
}

/** Census batch input: "Unique ID, Street address, City, State, ZIP" without a header row. */
export function censusCsv(rows: GeocodeInput[]): string {
  const q = (v: string | null | undefined) => `"${(v ?? '').replace(/"/g, '""').replace(/[\r\n]+/g, ' ')}"`;
  return rows.map((r) => [r.npi, r.address1, r.city, r.state, r.postalCode?.slice(0, 5)].map(q).join(',')).join('\n') + '\n';
}

/** Parses the Census answer into npi -> coordinates (null when the address did not match). */
export function parseCensusCsv(text: string): Map<string, { lat: number; lng: number } | null> {
  const out = new Map<string, { lat: number; lng: number } | null>();
  const rows = parse(text, { relax_column_count: true, skip_empty_lines: true }) as string[][];
  for (const r of rows) {
    const [id, , status, , , coords] = r;
    if (!id) continue;
    const [lng, lat] = (coords ?? '').split(',').map(Number);
    out.set(id, status === 'Match' && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null);
  }
  return out;
}

@Injectable()
export class GeocoderService {
  private readonly logger = new Logger(GeocoderService.name);
  private running = false;
  /** A kick arrived while a run was finishing; run again so new rows are not left waiting. */
  private again = false;
  private retry: NodeJS.Timeout | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** Starts geocoding pending providers unless a run is already going. Never throws. */
  kick() {
    if (process.env.NPI_GEOCODING === 'false') return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    this.again = false;
    void this.drain()
      .catch((e) => {
        this.logger.warn(`Geocoding paused: ${(e as Error).message}. Retrying in 15 minutes.`);
        this.retry ??= setTimeout(() => {
          this.retry = null;
          this.kick();
        }, RETRY_MS).unref();
      })
      .finally(() => {
        this.running = false;
        if (this.again && !this.retry) this.kick();
      });
  }

  private async drain() {
    for (;;) {
      const pending = await this.prisma.npiProvider.findMany({
        where: { geocodeStatus: null },
        orderBy: { enumeratedAt: 'desc' },
        take: BATCH,
        select: { npi: true, address1: true, city: true, state: true, postalCode: true },
      });
      if (!pending.length) return;

      const usable = pending.filter((p) => p.address1 && p.state && STATES.has(p.state) && (p.city || p.postalCode));
      const skipped = pending.filter((p) => !usable.includes(p)).map((p) => p.npi);
      if (skipped.length) await this.prisma.npiProvider.updateMany({ where: { npi: { in: skipped } }, data: { geocodeStatus: 'skipped' } });
      if (!usable.length) continue;

      const result = await this.census(usable);
      const misses = usable.filter((p) => !result.get(p.npi)).map((p) => p.npi);
      const hits = usable.filter((p) => result.get(p.npi));
      for (let i = 0; i < hits.length; i += 200) {
        await this.prisma.$transaction(
          hits.slice(i, i + 200).map((p) => {
            const c = result.get(p.npi)!;
            // Only if the address is still the one we sent; a newer address waits for its own lookup.
            return this.prisma.npiProvider.updateMany({
              where: { npi: p.npi, geocodeStatus: null, address1: p.address1, postalCode: p.postalCode },
              data: { latitude: c.lat, longitude: c.lng, geocodeStatus: 'matched' },
            });
          }),
        );
      }
      for (const p of usable.filter((p) => misses.includes(p.npi))) {
        await this.prisma.npiProvider.updateMany({
          where: { npi: p.npi, geocodeStatus: null, address1: p.address1, postalCode: p.postalCode },
          data: { geocodeStatus: 'no_match' },
        });
      }
      this.logger.log(`Geocoded ${hits.length}/${usable.length} provider addresses`);
    }
  }

  private async census(rows: GeocodeInput[]) {
    const form = new FormData();
    form.set('benchmark', 'Public_AR_Current');
    form.set('addressFile', new Blob([censusCsv(rows)], { type: 'text/csv' }), 'addresses.csv');
    const res = await fetch(CENSUS_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(10 * 60_000) });
    if (!res.ok) throw new Error(`Census geocoder returned ${res.status}`);
    return parseCensusCsv(await res.text());
  }
}
