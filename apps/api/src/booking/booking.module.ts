import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Injectable, Logger, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser, CurrentUser, Public, Roles } from '../auth/decorators';
import { ZodPipe } from '../common/zod-validation.pipe';
import { NotificationsService } from '../notifications/notifications.service';
import { OutreachModule } from '../outreach/outreach.module';
import { MailerService } from '../outreach/mailer.service';
import { outreachConfig } from '../outreach/outreach.config';
import { readToken, textToHtml } from '../outreach/outreach.utils';
import { bookingConfig, buildIcs, generateSlots } from './booking.utils';
import { WebhooksService } from '../webhooks/webhooks.service';

const BookSchema = z.object({
  start: z.iso.datetime(),
  name: z.string().trim().min(1).max(120),
  email: z.email().max(200),
  notes: z.string().trim().max(1000).optional(),
});

const EARLY = ['DISCOVERED', 'QUALIFIED', 'OUTREACH', 'INTERESTED'];

/** Built-in booking page: leads pick a free slot; the meeting is saved, the lead moves on, invites go out. */
@Injectable()
export class BookingService {
  private readonly logger = new Logger(BookingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: MailerService,
    private readonly notifications: NotificationsService,
    private readonly webhooks: WebhooksService,
  ) {}

  private async leadFromToken(token: string) {
    const leadId = readToken('book', token);
    if (!leadId) throw new NotFoundException('This booking link is not valid');
    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      include: { company: { include: { contacts: { where: { doNotContact: false }, orderBy: { createdAt: 'asc' } } } } },
    });
    if (!lead) throw new NotFoundException('This booking link has expired');
    return lead;
  }

  private async freeSlots(organizationId: string, now = new Date()) {
    const cfg = bookingConfig();
    const busy = await this.prisma.meeting.findMany({
      where: { organizationId, status: 'BOOKED', endsAt: { gte: now }, startsAt: { lte: new Date(now.getTime() + (cfg.daysAhead + 1) * 86_400_000) } },
      select: { startsAt: true, endsAt: true },
    });
    return generateSlots(cfg, now, busy.map((b) => ({ start: b.startsAt, end: b.endsAt })));
  }

  async availability(token: string) {
    const lead = await this.leadFromToken(token);
    const cfg = bookingConfig();
    const upcoming = await this.prisma.meeting.findFirst({ where: { leadId: lead.id, status: 'BOOKED', startsAt: { gte: new Date() } }, orderBy: { startsAt: 'asc' } });
    const contact = lead.company.contacts.find((c) => c.email);
    return {
      company: lead.company.name,
      host: outreachConfig().fromName,
      durationMin: cfg.durationMin,
      timezone: cfg.timezone,
      meetingLink: cfg.meetingLink ? true : false,
      prefill: { name: contact && !/\bteam\b/i.test(contact.name) ? contact.name : '', email: contact?.email ?? '' },
      upcoming: upcoming ? { start: upcoming.startsAt, end: upcoming.endsAt } : null,
      slots: (await this.freeSlots(lead.organizationId)).map((s) => s.toISOString()),
    };
  }

  async book(token: string, input: z.infer<typeof BookSchema>) {
    const lead = await this.leadFromToken(token);
    const cfg = bookingConfig();
    const start = new Date(input.start);
    if (!(await this.freeSlots(lead.organizationId)).some((s) => s.getTime() === start.getTime())) {
      throw new ConflictException('That time was just taken. Please pick another one.');
    }
    const end = new Date(start.getTime() + cfg.durationMin * 60_000);

    const meeting = await this.prisma.$transaction(async (tx) => {
      const clash = await tx.meeting.count({ where: { organizationId: lead.organizationId, status: 'BOOKED', startsAt: { lt: end }, endsAt: { gt: start } } });
      if (clash) throw new ConflictException('That time was just taken. Please pick another one.');
      // Rebooking replaces this lead's earlier upcoming meeting.
      await tx.meeting.updateMany({ where: { leadId: lead.id, status: 'BOOKED', startsAt: { gte: new Date() } }, data: { status: 'CANCELLED' } });
      return tx.meeting.create({
        data: { organizationId: lead.organizationId, leadId: lead.id, startsAt: start, endsAt: end, attendeeName: input.name, attendeeEmail: input.email.toLowerCase(), notes: input.notes },
      });
    });

    const when = this.formatWhen(start, cfg.timezone);
    if (EARLY.includes(lead.stage)) {
      await this.prisma.lead.update({ where: { id: lead.id }, data: { stage: 'MEETING_BOOKED' } });
      await this.prisma.activity.create({
        data: { organizationId: lead.organizationId, leadId: lead.id, type: 'STAGE_CHANGE', content: `Stage changed from ${lead.stage} to MEETING_BOOKED (booked on the booking page)`, meta: { from: lead.stage, to: 'MEETING_BOOKED' }, actorType: 'SYSTEM', actorId: 'booking' },
      });
    }
    await this.prisma.activity.create({
      data: { organizationId: lead.organizationId, leadId: lead.id, type: 'MEETING_BOOKED', content: `${input.name} (${input.email}) booked a ${cfg.durationMin}-minute call for ${when}.${input.notes ? `\nNotes: ${input.notes}` : ''}`, actorType: 'SYSTEM', actorId: 'booking' },
    });
    await this.notifications.notify({
      organizationId: lead.organizationId,
      leadId: lead.id,
      type: 'meeting',
      title: `📅 Meeting booked: ${lead.company.name}`,
      body: `${input.name} booked ${when}.${input.notes ? ` Notes: ${input.notes.slice(0, 120)}` : ''}`,
      url: `/leads/${lead.id}`,
    });
    await this.sendInvites(meeting.id, 'REQUEST').catch((e) => this.logger.warn(`Invite email failed: ${(e as Error).message}`));
    const meetingData = { id: meeting.id, startsAt: start.toISOString(), endsAt: end.toISOString(), when, attendeeName: input.name, attendeeEmail: input.email, notes: input.notes ?? null, meetingLink: cfg.meetingLink || null };
    await this.webhooks.emitLead(lead.organizationId, 'meeting.booked', lead.id, { meeting: meetingData });
    if (EARLY.includes(lead.stage)) await this.webhooks.emitLead(lead.organizationId, 'lead.stage_changed', lead.id, { from: lead.stage, to: 'MEETING_BOOKED', by: 'booking' });
    return { booked: true, start, end, when };
  }

  private formatWhen(d: Date, timeZone: string) {
    return `${new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d)} (${timeZone})`;
  }

  /** Calendar invite to the lead, plus a copy to our mailbox so it lands in our calendar too. */
  private async sendInvites(meetingId: string, method: 'REQUEST' | 'CANCEL') {
    const m = await this.prisma.meeting.findUniqueOrThrow({ where: { id: meetingId }, include: { lead: { include: { company: true } } } });
    const out = outreachConfig();
    const cfg = bookingConfig();
    if (!out.smtp) return;
    const title = `${out.fromName.split(' from ')[0]} (Bizaffix) x ${m.lead.company.name}`;
    const description = [
      `${cfg.durationMin}-minute call with ${out.fromName}.`,
      cfg.meetingLink ? `Join: ${cfg.meetingLink}` : 'We will share the call link before the meeting.',
      m.notes ? `Notes: ${m.notes}` : '',
    ].filter(Boolean).join('\n');
    const ics = buildIcs({
      uid: `${m.id}@${out.fromEmail.split('@')[1] || 'bizaffix'}`,
      start: m.startsAt,
      end: m.endsAt,
      title,
      description,
      location: cfg.meetingLink || undefined,
      organizerName: out.fromName,
      organizerEmail: out.fromEmail,
      attendeeName: m.attendeeName,
      attendeeEmail: m.attendeeEmail,
      method,
    });
    const when = this.formatWhen(m.startsAt, cfg.timezone);
    const text =
      method === 'REQUEST'
        ? `Hi ${m.attendeeName.split(' ')[0]},\n\nYou're booked in: ${when}.\n${description}\n\nThe calendar invite is attached. If you need a different time, just reply to this email.\n\nBest,\n${out.fromName}`
        : `Hi ${m.attendeeName.split(' ')[0]},\n\nOur call on ${when} has been cancelled. Reply to this email if you'd like a new time.\n\nBest,\n${out.fromName}`;
    const subject = method === 'REQUEST' ? `Confirmed: ${title}, ${when}` : `Cancelled: ${title}`;
    for (const to of [m.attendeeEmail, out.fromEmail]) {
      await this.mailer.send({
        to,
        subject,
        text,
        html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">${textToHtml(text)}</div>`,
        messageId: this.mailer.newMessageId(),
        icalEvent: { method, content: ics },
      });
    }
  }

  /* ---------------- In-app ---------------- */

  list(organizationId: string, scope: 'upcoming' | 'past') {
    const now = new Date();
    return this.prisma.meeting.findMany({
      where: { organizationId, ...(scope === 'upcoming' ? { endsAt: { gte: now } } : { endsAt: { lt: now } }) },
      orderBy: { startsAt: scope === 'upcoming' ? 'asc' : 'desc' },
      take: 100,
      include: { lead: { select: { id: true, stage: true, company: { select: { name: true } } } } },
    });
  }

  async cancel(user: AuthUser, id: string) {
    const m = await this.prisma.meeting.findFirst({ where: { id, organizationId: user.organizationId } });
    if (!m) throw new NotFoundException('Meeting not found');
    if (m.status !== 'BOOKED') throw new BadRequestException('This meeting is already cancelled');
    await this.prisma.meeting.update({ where: { id }, data: { status: 'CANCELLED' } });
    await this.prisma.activity.create({ data: { organizationId: m.organizationId, leadId: m.leadId, type: 'MEETING_CANCELLED', content: `Meeting on ${this.formatWhen(m.startsAt, bookingConfig().timezone)} cancelled.`, actorId: user.userId } });
    await this.sendInvites(id, 'CANCEL').catch((e) => this.logger.warn(`Cancel email failed: ${(e as Error).message}`));
    await this.webhooks.emitLead(m.organizationId, 'meeting.cancelled', m.leadId, { meeting: { id: m.id, startsAt: m.startsAt.toISOString(), attendeeName: m.attendeeName, attendeeEmail: m.attendeeEmail } });
    return { cancelled: true };
  }
}

/** Reached by leads from the link in our reply: no login. */
@Public()
@Controller('booking')
export class BookingPublicController {
  constructor(private readonly booking: BookingService) {}

  @Get(':token')
  availability(@Param('token') token: string) {
    return this.booking.availability(token);
  }

  @Post(':token')
  @HttpCode(200)
  book(@Param('token') token: string, @Body(new ZodPipe(BookSchema)) body: z.infer<typeof BookSchema>) {
    return this.booking.book(token, body);
  }
}

@Controller('meetings')
export class MeetingsController {
  constructor(private readonly booking: BookingService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query('scope') scope?: string) {
    return this.booking.list(user.organizationId, scope === 'past' ? 'past' : 'upcoming');
  }

  @Roles('ADMIN', 'SALES')
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.booking.cancel(user, id);
  }
}

@Module({
  imports: [OutreachModule],
  controllers: [BookingPublicController, MeetingsController],
  providers: [BookingService],
})
export class BookingModule {}
