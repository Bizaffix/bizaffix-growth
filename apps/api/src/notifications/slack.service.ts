import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { decrypt, encrypt } from '../common/crypto';

export interface SlackMessage {
  /** Fallback text (shown in phone notifications). */
  text: string;
  /** Bold first line. */
  title: string;
  /** Lines shown under the title. */
  lines?: string[];
  /** Link buttons. */
  buttons?: { text: string; url: string }[];
}

const isSlackWebhook = (u: string) => /^https:\/\/hooks\.slack\.com\/(services|workflows|triggers)\/[A-Za-z0-9/_-]+$/.test(u);

/** Posts alerts to a Slack channel through an Incoming Webhook (set per organization, stored encrypted). */
@Injectable()
export class SlackService {
  private readonly logger = new Logger(SlackService.name);

  constructor(private readonly prisma: PrismaService) {}

  async settings(organizationId: string) {
    const o = await this.prisma.organization.findUnique({ where: { id: organizationId }, select: { slackWebhookEncrypted: true, slackDailySummary: true } });
    return { configured: !!o?.slackWebhookEncrypted, dailySummary: o?.slackDailySummary ?? true };
  }

  async update(organizationId: string, input: { webhookUrl?: string | null; dailySummary?: boolean }) {
    const data: { slackWebhookEncrypted?: string | null; slackDailySummary?: boolean } = {};
    if (input.webhookUrl !== undefined) {
      const url = input.webhookUrl?.trim() || null;
      if (url && !isSlackWebhook(url)) throw new BadRequestException('Paste a Slack Incoming Webhook URL (it starts with https://hooks.slack.com/)');
      data.slackWebhookEncrypted = url ? encrypt(url) : null;
    }
    if (input.dailySummary !== undefined) data.slackDailySummary = input.dailySummary;
    await this.prisma.organization.update({ where: { id: organizationId }, data });
    return this.settings(organizationId);
  }

  /** Sends to the organization's channel. Returns false if Slack isn't set up or the post failed. Never throws. */
  async send(organizationId: string, msg: SlackMessage, opts: { dailySummary?: boolean } = {}): Promise<boolean> {
    try {
      const o = await this.prisma.organization.findUnique({ where: { id: organizationId }, select: { slackWebhookEncrypted: true, slackDailySummary: true } });
      if (!o?.slackWebhookEncrypted) return false;
      if (opts.dailySummary && !o.slackDailySummary) return false;
      return await this.post(decrypt(o.slackWebhookEncrypted), msg);
    } catch (e) {
      this.logger.warn(`Slack alert failed: ${(e as Error).message}`);
      return false;
    }
  }

  /** Test message, throwing a readable error so the settings screen can show it. */
  async test(organizationId: string) {
    const o = await this.prisma.organization.findUnique({ where: { id: organizationId }, select: { slackWebhookEncrypted: true } });
    if (!o?.slackWebhookEncrypted) throw new BadRequestException('Add a Slack webhook URL first');
    const ok = await this.post(decrypt(o.slackWebhookEncrypted), {
      text: 'Bizaffix alerts are connected',
      title: '✅ Bizaffix alerts are connected',
      lines: ['Website down / back up, SSL expiry and daily audit summaries will be posted in this channel.'],
    });
    if (!ok) throw new BadRequestException('Slack rejected the message. Check the webhook URL is still active.');
    return { sent: true };
  }

  private async post(url: string, msg: SlackMessage): Promise<boolean> {
    const blocks: object[] = [{ type: 'section', text: { type: 'mrkdwn', text: `*${msg.title}*${msg.lines?.length ? `\n${msg.lines.join('\n')}` : ''}` } }];
    if (msg.buttons?.length) {
      blocks.push({
        type: 'actions',
        elements: msg.buttons.filter((b) => /^https?:\/\//.test(b.url)).map((b) => ({ type: 'button', text: { type: 'plain_text', text: b.text }, url: b.url })),
      });
    }
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: msg.text, blocks }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) this.logger.warn(`Slack webhook returned ${res.status}: ${(await res.text().catch(() => '')).slice(0, 100)}`);
    return res.ok;
  }
}
