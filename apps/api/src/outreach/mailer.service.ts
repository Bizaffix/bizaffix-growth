import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import { outreachConfig, OutreachConfig } from './outreach.config';

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  messageId: string;
  inReplyTo?: string | null;
  references?: string[];
  unsubscribeUrl?: string;
  /** Calendar invite (shown by Gmail/Outlook with Accept / Add to calendar). */
  icalEvent?: { method: 'REQUEST' | 'CANCEL'; content: string; filename?: string };
}

export class SmtpError extends Error {
  constructor(
    message: string,
    /** True when retrying will not help (5xx: bad recipient, rejected content...). */
    readonly permanent: boolean,
    readonly responseCode?: number,
  ) {
    super(message);
  }
}

/** Sends email over SMTP (any provider: Google Workspace, Outlook, Zoho, Hostinger...). */
@Injectable()
export class MailerService {
  private transporter: Transporter | null = null;
  private transporterKey = '';

  private transport(cfg: OutreachConfig): Transporter {
    if (!cfg.smtp) throw new SmtpError('SMTP is not configured (SMTP_HOST, SMTP_USER, SMTP_PASS)', true);
    const key = JSON.stringify(cfg.smtp);
    if (!this.transporter || this.transporterKey !== key) {
      this.transporter = nodemailer.createTransport({
        host: cfg.smtp.host,
        port: cfg.smtp.port,
        secure: cfg.smtp.secure,
        auth: cfg.smtp.user ? { user: cfg.smtp.user, pass: cfg.smtp.pass } : undefined,
        pool: true,
        maxConnections: 1,
      });
      this.transporterKey = key;
    }
    return this.transporter;
  }

  /** A new RFC 5322 Message-ID on the sending domain, e.g. "<k3j2...@bizaffix.com>". */
  newMessageId(): string {
    const domain = outreachConfig().fromEmail.split('@')[1] || 'localhost';
    return `<${Date.now().toString(36)}.${randomBytes(9).toString('hex')}@${domain}>`;
  }

  async send(mail: OutgoingEmail): Promise<{ messageId: string }> {
    const cfg = outreachConfig();
    const headers: Record<string, string> = {};
    if (mail.unsubscribeUrl) {
      // RFC 2369 + RFC 8058 one-click unsubscribe (required by Gmail/Yahoo for bulk senders).
      headers['List-Unsubscribe'] = `<${mail.unsubscribeUrl}>`;
      headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
    }
    try {
      await this.transport(cfg).sendMail({
        from: { name: cfg.fromName, address: cfg.fromEmail },
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        messageId: mail.messageId,
        inReplyTo: mail.inReplyTo ?? undefined,
        references: mail.references?.length ? mail.references : undefined,
        headers,
        icalEvent: mail.icalEvent ? { method: mail.icalEvent.method, content: mail.icalEvent.content, filename: mail.icalEvent.filename ?? 'invite.ics' } : undefined,
      });
      return { messageId: mail.messageId };
    } catch (e) {
      const err = e as { message?: string; responseCode?: number; code?: string };
      const code = err.responseCode;
      const permanent = (code != null && code >= 500) || err.code === 'EAUTH' || err.code === 'EENVELOPE';
      throw new SmtpError(err.message ?? String(e), permanent, code);
    }
  }

  /** Checks the SMTP login without sending anything. */
  async verify(): Promise<void> {
    await this.transport(outreachConfig()).verify();
  }
}
