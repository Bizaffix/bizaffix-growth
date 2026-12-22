import { Body, Controller, ForbiddenException, Get, HttpCode, InternalServerErrorException, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthUser, CurrentUser, Public } from '../auth/decorators';
import { metaLeadsConfig } from './meta-leads.config';
import { MetaLeadsService } from './meta-leads.service';
import { extractLeadgenEvents, MetaWebhookBody, verifyMetaSignature } from './meta-leads.utils';

@Controller('integrations/meta')
export class MetaLeadsController {
  constructor(private readonly metaLeads: MetaLeadsService) {}

  /** Setup card in the app (signed-in users). */
  @Get('status')
  status(@CurrentUser() user: AuthUser) {
    return this.metaLeads.status(user.organizationId);
  }

  /** Meta webhook verification handshake. */
  @Public()
  @Get('webhook')
  verify(@Query('hub.mode') mode: string, @Query('hub.verify_token') verifyToken: string, @Query('hub.challenge') challenge: string, @Res() res: Response) {
    const expected = metaLeadsConfig().verifyToken;
    if (mode === 'subscribe' && expected && verifyToken === expected) {
      res.status(200).type('text/plain').send(String(challenge ?? ''));
      return;
    }
    res.status(403).send('Forbidden');
  }

  /** Lead form submissions (Page `leadgen` events). Only signed requests from Meta are accepted. */
  @Public()
  @Post('webhook')
  @HttpCode(200)
  async webhook(@Req() req: Request & { rawBody?: Buffer }, @Body() body: MetaWebhookBody) {
    if (!verifyMetaSignature(metaLeadsConfig().appSecret, req.rawBody, req.header('x-hub-signature-256'))) {
      throw new ForbiddenException('Invalid signature');
    }
    const outcomes: string[] = [];
    for (const event of extractLeadgenEvents(body)) {
      outcomes.push(await this.metaLeads.handle(event).catch(() => 'failed'));
    }
    // A non-200 answer makes Meta deliver the batch again later; leads already imported are skipped then.
    if (outcomes.includes('failed')) throw new InternalServerErrorException('Some leads could not be imported yet');
    return { ok: true, received: outcomes.length };
  }
}
