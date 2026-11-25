import { Body, Controller, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuthUser, CurrentUser, Roles } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { LlmService } from '../llm/llm.service';
import { SequencesService } from './sequences.service';
import { OutreachEngine } from './engine.service';
import { InboxService } from './inbox.service';
import { MailerService } from './mailer.service';
import { inSendingWindow, outreachConfig } from './outreach.config';
import {
  ContactPrefsSchema,
  EditMessageSchema,
  EnrollSchema,
  ListEnrollmentsSchema,
  ListMessagesSchema,
  SequenceSchema,
  SequenceStatusSchema,
  TestEmailSchema,
} from './outreach.schemas';

@Controller('outreach')
export class OutreachController {
  constructor(
    private readonly sequences: SequencesService,
    private readonly engine: OutreachEngine,
    private readonly inbox: InboxService,
    private readonly mailer: MailerService,
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
  ) {}

  /** What is configured, what is waiting, and what needs attention. */
  @Get('status')
  async status(@CurrentUser() user: AuthUser) {
    const cfg = outreachConfig();
    const org = user.organizationId;
    const since = new Date(Date.now() - 86_400_000);
    const [pendingApproval, queued, sent24h, replies7d, sync] = await Promise.all([
      this.prisma.outreachMessage.count({ where: { organizationId: org, status: 'PENDING_APPROVAL' } }),
      this.prisma.outreachMessage.count({ where: { organizationId: org, status: 'QUEUED' } }),
      this.prisma.outreachMessage.count({ where: { channel: 'EMAIL', direction: 'OUTBOUND', status: 'SENT', sentAt: { gte: since } } }),
      this.prisma.outreachMessage.count({ where: { organizationId: org, direction: 'INBOUND', createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) } } }),
      cfg.imap ? this.prisma.mailboxSyncState.findUnique({ where: { mailbox: cfg.imap.user } }) : null,
    ]);
    const warnings: string[] = [];
    if (!cfg.smtp) warnings.push('Email sending is off: set SMTP_HOST, SMTP_USER, SMTP_PASS and OUTREACH_FROM_EMAIL in apps/api/.env.');
    if (!cfg.imap) warnings.push('Reply detection is off: set IMAP_HOST (and IMAP_USER/IMAP_PASS if they differ from SMTP).');
    if (!cfg.physicalAddress) warnings.push('Add OUTREACH_PHYSICAL_ADDRESS: commercial email must include a postal address (CAN-SPAM).');
    if (/localhost|127\.0\.0\.1/.test(cfg.publicApiUrl)) warnings.push('PUBLIC_API_URL points to localhost, so unsubscribe links and open tracking only work on this computer. Set it to the public API address before real sending.');
    if (!this.llm.enabled) warnings.push('Claude is not configured: emails use the fallback template and replies are sorted by simple rules.');
    if (sync?.lastError) warnings.push(`Last inbox check failed: ${sync.lastError}`);

    return {
      email: { configured: !!cfg.smtp, from: cfg.fromEmail ? `${cfg.fromName} <${cfg.fromEmail}>` : null, host: cfg.smtp?.host ?? null },
      inbox: { configured: !!cfg.imap, host: cfg.imap?.host ?? null, lastSyncAt: sync?.lastSyncAt ?? null, lastError: sync?.lastError ?? null },
      whatsapp: { configured: !!cfg.whatsapp, webhookUrl: `${cfg.publicApiUrl}/outreach/whatsapp/webhook` },
      ai: this.llm.enabled,
      limits: {
        dailyLimit: cfg.dailyLimit,
        sentLast24h: sent24h,
        perMinute: cfg.perTick,
        sendHours: cfg.sendHours,
        sendDays: cfg.sendDays,
        timezone: cfg.timezone,
        inWindowNow: inSendingWindow(cfg),
      },
      trackOpens: cfg.trackOpens,
      counts: { pendingApproval, queued, replies7d },
      warnings,
    };
  }

  @Roles('ADMIN')
  @Post('test-email')
  async testEmail(@Body(new ZodPipe(TestEmailSchema)) body: z.infer<typeof TestEmailSchema>) {
    const cfg = outreachConfig();
    await this.mailer.send({
      to: body.to,
      subject: 'Bizaffix outreach test',
      text: `This is a test email from the Bizaffix Growth Platform.\n\nSMTP: ${cfg.smtp?.host}\nFrom: ${cfg.fromEmail}`,
      html: `<p>This is a test email from the Bizaffix Growth Platform.</p><p>SMTP: ${cfg.smtp?.host}<br>From: ${cfg.fromEmail}</p>`,
      messageId: this.mailer.newMessageId(),
    });
    return { sent: true };
  }

  @Roles('ADMIN', 'SALES')
  @Post('sync')
  syncInbox() {
    return this.inbox.sync();
  }

  /* ---------------- Sequences ---------------- */

  @Get('sequences')
  listSequences(@CurrentUser() user: AuthUser) {
    return this.sequences.list(user.organizationId);
  }

  @Get('sequences/:id')
  getSequence(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.sequences.get(user.organizationId, id);
  }

  @Roles('ADMIN', 'SALES')
  @Post('sequences')
  createSequence(@CurrentUser() user: AuthUser, @Body(new ZodPipe(SequenceSchema)) body: z.infer<typeof SequenceSchema>) {
    return this.sequences.create(user, body);
  }

  @Roles('ADMIN', 'SALES')
  @Put('sequences/:id')
  updateSequence(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body(new ZodPipe(SequenceSchema)) body: z.infer<typeof SequenceSchema>) {
    return this.sequences.update(user, id, body);
  }

  @Roles('ADMIN', 'SALES')
  @Patch('sequences/:id/status')
  setSequenceStatus(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body(new ZodPipe(SequenceStatusSchema)) body: z.infer<typeof SequenceStatusSchema>) {
    return this.sequences.setStatus(user, id, body.status);
  }

  @Roles('ADMIN', 'SALES')
  @Post('sequences/:id/enroll')
  enroll(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body(new ZodPipe(EnrollSchema)) body: z.infer<typeof EnrollSchema>) {
    return this.sequences.enroll(user, id, body);
  }

  /* ---------------- Enrollments ---------------- */

  @Get('enrollments')
  listEnrollments(@CurrentUser() user: AuthUser, @Query(new ZodPipe(ListEnrollmentsSchema)) q: z.infer<typeof ListEnrollmentsSchema>) {
    return this.sequences.listEnrollments(user.organizationId, q);
  }

  @Roles('ADMIN', 'SALES')
  @Post('enrollments/:id/pause')
  pause(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.sequences.enrollmentAction(user, id, 'pause');
  }

  @Roles('ADMIN', 'SALES')
  @Post('enrollments/:id/resume')
  resume(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.sequences.enrollmentAction(user, id, 'resume');
  }

  @Roles('ADMIN', 'SALES')
  @Post('enrollments/:id/stop')
  stop(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.sequences.enrollmentAction(user, id, 'stop');
  }

  /* ---------------- Messages / approval queue ---------------- */

  @Get('messages')
  listMessages(@CurrentUser() user: AuthUser, @Query(new ZodPipe(ListMessagesSchema)) q: z.infer<typeof ListMessagesSchema>) {
    return this.sequences.listMessages(user.organizationId, q);
  }

  @Roles('ADMIN', 'SALES')
  @Patch('messages/:id')
  editMessage(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body(new ZodPipe(EditMessageSchema)) body: z.infer<typeof EditMessageSchema>) {
    return this.engine.edit(user, id, body);
  }

  @Roles('ADMIN', 'SALES')
  @Post('messages/:id/approve')
  approve(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body(new ZodPipe(EditMessageSchema)) body: z.infer<typeof EditMessageSchema>) {
    return this.engine.approve(user, id, body ?? {});
  }

  @Roles('ADMIN', 'SALES')
  @Post('messages/:id/reject')
  reject(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.engine.reject(user, id);
  }

  /** Draft our answer (with booking link) to a reply from a lead. */
  @Roles('ADMIN', 'SALES')
  @Post('messages/:id/draft-reply')
  draftReply(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.engine.draftReplyFor(user, id);
  }

  @Roles('ADMIN', 'SALES')
  @Post('messages/:id/regenerate')
  regenerate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.engine.regenerate(user, id);
  }

  /* ---------------- Contacts ---------------- */

  @Roles('ADMIN', 'SALES')
  @Patch('contacts/:id')
  updateContact(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body(new ZodPipe(ContactPrefsSchema)) body: z.infer<typeof ContactPrefsSchema>) {
    return this.sequences.updateContact(user, id, body);
  }
}
