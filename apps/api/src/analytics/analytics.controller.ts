import { Body, Controller, Delete, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AuthUser, CurrentUser, Public, Roles } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';
import { AnalyticsService } from './analytics.service';
import { GoogleOAuthService } from './google-oauth.service';

const SiteSchema = z.object({
  connectionId: z.string().min(1),
  name: z.string().trim().min(1).max(100),
  ga4PropertyId: z.string().regex(/^\d+$/).optional(),
  gscSiteUrl: z.string().max(500).optional(),
});
const ReportQuery = z.object({ days: z.coerce.number().int().refine((d) => [7, 28, 90].includes(d)).default(28) });

@Controller()
export class AnalyticsController {
  constructor(
    private readonly oauth: GoogleOAuthService,
    private readonly analytics: AnalyticsService,
  ) {}

  @Get('integrations/google/status')
  async status(@CurrentUser() user: AuthUser) {
    return { configured: this.oauth.configured, connections: await this.oauth.list(user.organizationId) };
  }

  @Roles('ADMIN')
  @Get('integrations/google/auth-url')
  authUrl(@CurrentUser() user: AuthUser) {
    return this.oauth.authUrl(user.organizationId, user.userId);
  }

  /** Google redirects the browser here after consent. */
  @Public()
  @Get('integrations/google/callback')
  async callback(@Query('code') code: string, @Query('state') state: string, @Query('error') error: string, @Res() res: Response) {
    const web = (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',')[0];
    if (error || !code) return res.redirect(`${web}/analytics?error=${encodeURIComponent(error ?? 'missing_code')}`);
    try {
      await this.oauth.handleCallback(code, state);
      return res.redirect(`${web}/analytics?connected=1`);
    } catch (e) {
      return res.redirect(`${web}/analytics?error=${encodeURIComponent((e as Error).message)}`);
    }
  }

  @Roles('ADMIN')
  @Delete('integrations/google/connections/:id')
  disconnect(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.oauth.disconnect(user.organizationId, id);
  }

  @Roles('ADMIN')
  @Get('integrations/google/connections/:id/properties')
  properties(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.analytics.availableProperties(user.organizationId, id);
  }

  @Get('analytics/sites')
  sites(@CurrentUser() user: AuthUser) {
    return this.analytics.listSites(user.organizationId);
  }

  @Roles('ADMIN')
  @Post('analytics/sites')
  createSite(@CurrentUser() user: AuthUser, @Body(new ZodPipe(SiteSchema)) body: z.infer<typeof SiteSchema>) {
    return this.analytics.createSite(user.organizationId, body);
  }

  @Roles('ADMIN')
  @Delete('analytics/sites/:id')
  deleteSite(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.analytics.deleteSite(user.organizationId, id);
  }

  @Get('analytics/sites/:id/report')
  report(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query(new ZodPipe(ReportQuery)) q: z.infer<typeof ReportQuery>) {
    return this.analytics.report(user.organizationId, id, q.days);
  }
}
