import { Injectable, Logger } from '@nestjs/common';
import { ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import { PrismaService } from '../prisma/prisma.service';
import { outreachConfig } from './outreach.config';
import { OutreachEngine } from './engine.service';
import { extractMessageIds, normalizeEmail, stripQuotedReply } from './outreach.utils';

const MAX_PER_SYNC = 200;
const FIRST_SYNC_DAYS = 14;

/** Reads new messages from the outreach mailbox over IMAP and hands replies/bounces to the engine. */
@Injectable()
export class InboxService {
  private readonly logger = new Logger(InboxService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: OutreachEngine,
  ) {}

  async sync(): Promise<{ fetched: number; matched: number } | { skipped: string }> {
    const cfg = outreachConfig();
    if (!cfg.imap) return { skipped: 'IMAP is not configured' };
    if (this.running) return { skipped: 'A sync is already running' };
    this.running = true;
    const mailbox = cfg.imap.user;
    try {
      const { sources, uidValidity, lastUid } = await this.fetchNew(cfg.imap);
      let matched = 0;
      for (const source of sources) {
        try {
          const mail = await simpleParser(source);
          const r = await this.process(mail, source.toString('utf8'), cfg.fromEmail);
          if (r !== 'unmatched' && r !== 'duplicate' && r !== 'ignored') matched++;
        } catch (e) {
          this.logger.warn(`Could not process an inbox message: ${(e as Error).message}`);
        }
      }
      await this.prisma.mailboxSyncState.upsert({
        where: { mailbox },
        create: { mailbox, uidValidity, lastUid, lastSyncAt: new Date() },
        update: { uidValidity, lastUid, lastSyncAt: new Date(), lastError: null },
      });
      return { fetched: sources.length, matched };
    } catch (e) {
      const message = (e as Error).message;
      this.logger.warn(`Inbox sync failed: ${message}`);
      await this.prisma.mailboxSyncState
        .update({ where: { mailbox }, data: { lastError: message.slice(0, 500), lastSyncAt: new Date() } })
        .catch(() => this.prisma.mailboxSyncState.create({ data: { mailbox, uidValidity: '', lastUid: 0, lastError: message.slice(0, 500) } }));
      throw e;
    } finally {
      this.running = false;
    }
  }

  private async fetchNew(imap: NonNullable<ReturnType<typeof outreachConfig>['imap']>) {
    const client = new ImapFlow({ host: imap.host, port: imap.port, secure: imap.secure, auth: { user: imap.user, pass: imap.pass }, logger: false });
    const sources: Buffer[] = [];
    await client.connect();
    try {
      const lock = await client.getMailboxLock('INBOX');
      try {
        const mb = client.mailbox;
        if (!mb) throw new Error('Could not open INBOX');
        const uidValidity = String(mb.uidValidity);
        const state = await this.prisma.mailboxSyncState.findUnique({ where: { mailbox: imap.user } });
        const fresh = !state || state.uidValidity !== uidValidity;

        let uids: number[];
        if (fresh) {
          const r = await client.search({ since: new Date(Date.now() - FIRST_SYNC_DAYS * 86_400_000) }, { uid: true });
          uids = Array.isArray(r) ? r : [];
        } else if (mb.uidNext > state.lastUid + 1) {
          const r = await client.search({ uid: `${state.lastUid + 1}:*` }, { uid: true });
          uids = (Array.isArray(r) ? r : []).filter((u) => u > state.lastUid);
        } else {
          uids = [];
        }
        uids = uids.sort((a, b) => a - b).slice(0, MAX_PER_SYNC);

        if (uids.length) {
          const messages = await client.fetchAll(uids.join(','), { uid: true, source: true }, { uid: true });
          for (const m of messages.sort((a, b) => a.uid - b.uid)) if (m.source) sources.push(m.source);
        }
        const lastUid = uids.length ? uids[uids.length - 1] : fresh ? Math.max(0, mb.uidNext - 1) : state.lastUid;
        return { sources, uidValidity, lastUid };
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => undefined);
    }
  }

  private async process(mail: ParsedMail, raw: string, ourAddress: string) {
    const from = mail.from?.value?.[0]?.address ?? '';
    if (!from || normalizeEmail(from) === normalizeEmail(ourAddress)) return 'ignored' as const;

    const header = (name: string) => {
      const v = mail.headers.get(name);
      if (v == null) return '';
      if (typeof v === 'string') return v;
      if (typeof v === 'object' && 'value' in v) return String((v as { value: unknown }).value);
      return String(v);
    };
    const autoSubmitted =
      (header('auto-submitted') !== '' && header('auto-submitted').toLowerCase() !== 'no') ||
      header('x-autoreply') !== '' ||
      header('x-autorespond') !== '' ||
      /auto_reply|auto-reply/i.test(header('precedence'));
    const isDeliveryReport = /multipart\/report/i.test(header('content-type')) || /mailer-daemon|postmaster/i.test(from);
    const references = typeof mail.references === 'string' ? [mail.references] : (mail.references ?? []);
    const text = mail.text ?? (typeof mail.html === 'string' ? mail.html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ') : '');

    return this.engine.handleInbound({
      channel: 'EMAIL',
      from,
      subject: mail.subject ?? '',
      text: isDeliveryReport ? text.slice(0, 2000) : stripQuotedReply(text),
      externalId: mail.messageId ?? null,
      inReplyTo: mail.inReplyTo ?? null,
      references,
      autoSubmitted,
      isDeliveryReport,
      bounceIds: isDeliveryReport ? extractMessageIds(raw) : [],
      receivedAt: mail.date ?? new Date(),
    });
  }
}
