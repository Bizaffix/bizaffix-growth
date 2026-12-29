import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsAppClient, WhatsAppError } from '../outreach/whatsapp.client';

export const MAX_ALERT_NUMBERS = 5;
const DEFAULT_TEMPLATE = 'website_alert';

export interface WhatsAppAlert {
  title: string;
  lines: string[];
  url: string;
}

/** Cleans a phone number to E.164 (+923001234567). Throws when the country code is missing. */
export function normalizeAlertNumber(input: string): string {
  const n = input.replace(/[\s().-]/g, '').replace(/^00/, '+');
  if (!/^\+[1-9]\d{7,14}$/.test(n)) {
    throw new BadRequestException(`"${input.trim()}" is not a valid WhatsApp number. Include the country code, e.g. +923001234567`);
  }
  return n;
}

export const maskNumber = (n: string) => `${n.slice(0, 3)}•••${n.slice(-3)}`;

/** Meta rejects template values with line breaks, tabs or runs of spaces, and limits the total length. */
export function templateValue(text: string, max: number): string {
  const clean = text.replace(/\*/g, '').replace(/\s+/g, ' ').trim() || '-';
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Sends website alerts to the organization's phones, as a Meta-approved template. */
@Injectable()
export class WhatsAppAlertsService {
  private readonly logger = new Logger(WhatsAppAlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: WhatsAppClient,
  ) {}

  private async load(organizationId: string) {
    const o = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { whatsappAlertNumbers: true, whatsappAlertTemplate: true, whatsappAlertLanguage: true },
    });
    return { numbers: o?.whatsappAlertNumbers ?? [], template: o?.whatsappAlertTemplate || DEFAULT_TEMPLATE, language: o?.whatsappAlertLanguage || 'en' };
  }

  async settings(organizationId: string, masked = false) {
    const s = await this.load(organizationId);
    return { ...s, numbers: masked ? s.numbers.map(maskNumber) : s.numbers, serverReady: this.client.enabled };
  }

  async update(organizationId: string, input: { numbers?: string[]; template?: string; language?: string }) {
    const data: { whatsappAlertNumbers?: string[]; whatsappAlertTemplate?: string; whatsappAlertLanguage?: string } = {};
    if (input.numbers) data.whatsappAlertNumbers = [...new Set(input.numbers.filter((n) => n.trim()).map(normalizeAlertNumber))];
    if (input.template !== undefined) {
      const name = input.template.trim() || DEFAULT_TEMPLATE;
      if (!/^[a-z0-9_]+$/.test(name)) throw new BadRequestException('Template names use only lowercase letters, numbers and underscores');
      data.whatsappAlertTemplate = name;
    }
    if (input.language !== undefined) {
      const code = input.language.trim() || 'en';
      if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(code)) throw new BadRequestException('Use the template language code from Meta, e.g. en or en_US');
      data.whatsappAlertLanguage = code;
    }
    await this.prisma.organization.update({ where: { id: organizationId }, data });
    return this.settings(organizationId);
  }

  /** Alerts every saved number. Returns how many WhatsApp accepted. Never throws. */
  async send(organizationId: string, alert: WhatsAppAlert): Promise<number> {
    try {
      if (!this.client.enabled) return 0;
      return (await this.deliver(await this.load(organizationId), alert)).sent;
    } catch (e) {
      this.logger.warn(`WhatsApp alert failed: ${(e as Error).message}`);
      return 0;
    }
  }

  /** Test message, throwing a readable error so the settings screen can show it. */
  async test(organizationId: string) {
    if (!this.client.enabled) throw new BadRequestException('WhatsApp is not set up on the server yet (WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN)');
    const s = await this.load(organizationId);
    if (!s.numbers.length) throw new BadRequestException('Add a WhatsApp number first');
    const { sent, errors } = await this.deliver(s, {
      title: 'Test: Bizaffix alerts are connected',
      lines: ['You will get a message here when a website goes down or comes back up.'],
      url: 'https://bizaffix.com',
    });
    if (errors.length) throw new BadRequestException(`${sent} of ${s.numbers.length} sent. ${errors.join('; ')}`);
    return { sent };
  }

  private async deliver(s: { numbers: string[]; template: string; language: string }, alert: WhatsAppAlert) {
    const params = [templateValue(alert.title, 150), templateValue(alert.lines.join(' · '), 450), templateValue(alert.url, 300)];
    const errors: string[] = [];
    await Promise.all(
      s.numbers.map(async (to) => {
        const attempt = () => this.client.send({ kind: 'template', to, templateName: s.template, language: s.language, params });
        try {
          await attempt().catch((e) => {
            if (e instanceof WhatsAppError && e.permanent) throw e;
            return attempt(); // one retry for a network error, rate limit or Meta outage
          });
        } catch (e) {
          errors.push(`${maskNumber(to)}: ${(e as Error).message}`);
          this.logger.warn(`WhatsApp alert to ${maskNumber(to)} failed: ${(e as Error).message}`);
        }
      }),
    );
    return { sent: s.numbers.length - errors.length, errors };
  }
}
