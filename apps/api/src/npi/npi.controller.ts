import { Body, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AuthUser, CurrentUser, Roles } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';
import { NpiService } from './npi.service';
import { ExportSchema, ExportSelectedSchema, ImportProvidersSchema, ListProvidersSchema, ProviderFilterSchema, RegistrySearchSchema } from './npi.schemas';

/** US healthcare providers from the NPI Registry (NPPES). */
@Controller('npi')
export class NpiController {
  constructor(private readonly npi: NpiService) {}

  @Get('status')
  status() {
    return this.npi.status();
  }

  @Get('taxonomies')
  taxonomies() {
    return this.npi.taxonomies();
  }

  @Get('providers')
  list(@CurrentUser() user: AuthUser, @Query(new ZodPipe(ListProvidersSchema)) q: z.infer<typeof ListProvidersSchema>) {
    return this.npi.list(user.organizationId, q);
  }

  @Get('providers/map')
  map(@CurrentUser() user: AuthUser, @Query(new ZodPipe(ProviderFilterSchema)) q: z.infer<typeof ProviderFilterSchema>) {
    return this.npi.map(user.organizationId, q);
  }

  @Get('providers/export')
  async export(@CurrentUser() user: AuthUser, @Query(new ZodPipe(ExportSchema)) q: z.infer<typeof ExportSchema>, @Res() res: Response) {
    return this.sendCsv(res, await this.npi.exportCsv(user.organizationId, q));
  }

  /** Export of a selection: NPIs go in the body, since thousands of them do not fit in a URL. */
  @Post('providers/export')
  async exportSelected(@CurrentUser() user: AuthUser, @Body(new ZodPipe(ExportSelectedSchema)) body: z.infer<typeof ExportSelectedSchema>, @Res() res: Response) {
    return this.sendCsv(res, await this.npi.exportCsv(user.organizationId, { npis: body.npis }));
  }

  private sendCsv(res: Response, { csv, count, truncated }: { csv: string; count: number; truncated: boolean }) {
    res
      .status(200)
      .set({
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="npi-providers-${new Date().toISOString().slice(0, 10)}.csv"`,
        'cache-control': 'no-store',
        'x-export-count': String(count),
        'x-export-truncated': String(truncated),
        'access-control-expose-headers': 'content-disposition, x-export-count, x-export-truncated',
      })
      // BOM so Excel opens UTF-8 names correctly.
      .send('﻿' + csv);
  }

  @Get('providers/:npi')
  get(@CurrentUser() user: AuthUser, @Param('npi') npi: string) {
    return this.npi.get(user.organizationId, npi);
  }

  @Roles('ADMIN', 'SALES')
  @Post('registry-search')
  registrySearch(@CurrentUser() user: AuthUser, @Body(new ZodPipe(RegistrySearchSchema)) body: z.infer<typeof RegistrySearchSchema>) {
    return this.npi.registrySearch(user, body);
  }

  @Roles('ADMIN', 'SALES')
  @Post('providers/import')
  import(@CurrentUser() user: AuthUser, @Body(new ZodPipe(ImportProvidersSchema)) body: z.infer<typeof ImportProvidersSchema>) {
    return this.npi.import(user, body.npis);
  }

  @Roles('ADMIN')
  @Post('feed/run')
  runFeed() {
    return this.npi.runFeed();
  }
}
