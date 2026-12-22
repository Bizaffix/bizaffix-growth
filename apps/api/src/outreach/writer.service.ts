import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { BIZAFFIX_SERVICES, type AuditAiSummary, type AuditFinding, type BizaffixServiceKey } from '@bizaffix/shared';
import { LlmService } from '../llm/llm.service';
import { AgentRunService } from '../agents/agent-run.service';
import { outreachConfig } from './outreach.config';
import { firstName, renderTemplate, TemplateVars } from './outreach.utils';

export interface WriterContext {
  organizationId: string;
  leadId: string;
  company: {
    name: string;
    website: string | null;
    /** Where the company came from, e.g. "osm:node/1" (OpenStreetMap) or a Google place id. */
    sourceRef?: string | null;
    domain: string | null;
    city: string | null;
    country: string | null;
    industry: string | null;
    description: string | null;
    researchData: unknown;
  };
  contact: { name: string; title: string | null };
  audit: { overallScore: number | null; aiSummary: unknown; findings: unknown } | null;
  /** 0 = first touch. */
  stepIndex: number;
  channel: 'EMAIL' | 'WHATSAPP';
  variant: {
    subject: string | null;
    body: string | null;
    aiInstructions: string | null;
    waTemplateName: string | null;
    waParams: unknown;
  };
  /** Earlier outbound messages to this contact in the sequence, oldest first. */
  previous: { subject: string | null; body: string }[];
}

export interface ComposedMessage {
  subject: string | null;
  body: string;
  /** WhatsApp template params, already rendered. */
  waParams?: string[];
  generatedBy: 'llm' | 'template';
}

const EmailSchema = z.object({
  subject: z.string().describe('Short, specific, lowercase-friendly subject line (max 60 characters), no clickbait, no emojis'),
  body: z.string().describe('Plain-text email body including greeting and sign-off'),
});

const SYSTEM = `You write cold outreach emails for Bizaffix, a web, AI and digital-growth agency (services: ${Object.values(BIZAFFIX_SERVICES).join(', ')}).
Write like a thoughtful human, not a marketer:
- Plain text. 60-120 words for a first email, 30-70 words for a follow-up.
- Open with one specific, true observation about their business or website taken from the facts given. Never invent facts, numbers, names or clients.
- One clear, low-effort call to action (e.g. "Want me to send the full report?" or "Worth a 15-minute call next week?").
- No links, no attachments, no "I hope this email finds you well", no pushy or spammy wording, no ALL CAPS, no emojis.
- Do not add an unsubscribe line or postal address; they are appended automatically.
- Follow-ups: reply-style, short, add one new angle or helpful detail, never guilt-trip.
- Sign off with the sender's name only.`;

@Injectable()
export class WriterService {
  private readonly logger = new Logger(WriterService.name);

  constructor(
    private readonly llm: LlmService,
    private readonly agentRuns: AgentRunService,
  ) {}

  vars(ctx: WriterContext): TemplateVars {
    const summary = (ctx.audit?.aiSummary ?? null) as AuditAiSummary | null;
    return {
      company: ctx.company.name,
      firstName: firstName(ctx.contact.name),
      contactName: ctx.contact.name,
      website: ctx.company.website ?? '',
      domain: ctx.company.domain ?? '',
      city: ctx.company.city ?? '',
      industry: ctx.company.industry ?? '',
      auditScore: ctx.audit?.overallScore ?? '',
      auditHook: summary?.outreachHook ?? '',
      senderName: outreachConfig().fromName,
    };
  }

  async compose(ctx: WriterContext): Promise<ComposedMessage> {
    const vars = this.vars(ctx);
    const threadSubject = ctx.previous.find((p) => p.subject)?.subject ?? null;
    const followUpSubject = threadSubject ? (/^re:/i.test(threadSubject) ? threadSubject : `Re: ${threadSubject}`) : null;

    if (ctx.channel === 'WHATSAPP') {
      const params = Array.isArray(ctx.variant.waParams) ? (ctx.variant.waParams as unknown[]).map((p) => renderTemplate(String(p), vars)) : [];
      const body = ctx.variant.waTemplateName
        ? `[Template: ${ctx.variant.waTemplateName}] ${params.join(' | ')}`.trim()
        : renderTemplate(ctx.variant.body ?? '', vars);
      return { subject: null, body, waParams: params, generatedBy: 'template' };
    }

    // A written template always wins: the team controls the exact wording.
    if (ctx.variant.body?.trim()) {
      return {
        subject: ctx.variant.subject?.trim() ? renderTemplate(ctx.variant.subject, vars) : (followUpSubject ?? `Quick idea for ${ctx.company.name}`),
        body: renderTemplate(ctx.variant.body, vars),
        generatedBy: 'template',
      };
    }

    if (this.llm.enabled) {
      try {
        const out = await this.agentRuns.run(ctx.organizationId, 'outreach-writer', { leadId: ctx.leadId, step: ctx.stepIndex + 1 }, () =>
          this.llm.structured({ system: SYSTEM, prompt: this.prompt(ctx, vars), schema: EmailSchema, effort: 'low', maxTokens: 4000 }),
        );
        const subject = ctx.variant.subject?.trim()
          ? renderTemplate(ctx.variant.subject, vars)
          : ctx.stepIndex > 0 && followUpSubject
            ? followUpSubject
            : out.subject.trim();
        return { subject, body: out.body.trim(), generatedBy: 'llm' };
      } catch (e) {
        this.logger.warn(`AI writer failed, using the fallback template: ${(e as Error).message}`);
      }
    }
    return this.fallback(ctx, vars, followUpSubject);
  }

  private prompt(ctx: WriterContext, vars: TemplateVars): string {
    const r = (ctx.company.researchData ?? null) as {
      summary?: string;
      servicesOffered?: string[];
      targetCustomers?: string;
      likelyNeeds?: { service: string; reason: string }[];
      talkingPoints?: string[];
    } | null;
    const summary = (ctx.audit?.aiSummary ?? null) as AuditAiSummary | null;
    const findings = (Array.isArray(ctx.audit?.findings) ? (ctx.audit!.findings as AuditFinding[]) : []).slice(0, 4);
    const needs = (r?.likelyNeeds ?? []).map((n) => `${BIZAFFIX_SERVICES[n.service as BizaffixServiceKey] ?? n.service}: ${n.reason}`);

    return [
      `Write ${ctx.stepIndex === 0 ? 'the FIRST cold email' : `follow-up #${ctx.stepIndex} (reply in the same thread)`}.`,
      `Recipient: ${ctx.contact.name}${ctx.contact.title ? `, ${ctx.contact.title}` : ''} (greet as "${vars.firstName}") at ${ctx.company.name}.`,
      `Company: ${ctx.company.name} · ${[ctx.company.industry, ctx.company.city, ctx.company.country].filter(Boolean).join(' · ') || 'details unknown'} · ${
        ctx.company.website ??
        (ctx.company.sourceRef?.startsWith('osm:')
          ? 'website unknown (we have none on record; do NOT say or imply they have no website)'
          : 'no website')
      }`,
      r?.summary || ctx.company.description ? `About them: ${r?.summary ?? ctx.company.description}` : '',
      r?.servicesOffered?.length ? `They offer: ${r.servicesOffered.join(', ')}` : '',
      needs.length ? `Likely needs (from their website): ${needs.join('; ')}` : '',
      r?.talkingPoints?.length ? `Talking points: ${r.talkingPoints.join('; ')}` : '',
      ctx.audit?.overallScore != null ? `Our website audit score for them: ${ctx.audit.overallScore}/100.` : '',
      findings.length ? `Top audit findings: ${findings.map((f) => `${f.title} (${f.severity})`).join('; ')}` : '',
      summary?.outreachHook ? `Suggested opener from the audit: ${summary.outreachHook}` : '',
      ctx.variant.aiInstructions ? `Angle / instructions for this email: ${ctx.variant.aiInstructions}` : '',
      ctx.previous.length
        ? `Earlier emails in this thread (do not repeat them):\n${ctx.previous.map((p, i) => `#${i + 1} Subject: ${p.subject ?? ''}\n${p.body}`).join('\n---\n')}`
        : '',
      `Sender name for the sign-off: ${vars.senderName}`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  /**
   * Reply Writer Agent: drafts our answer to a lead's reply, answering what they asked and inviting
   * them to book a call with the booking link. The draft always waits for a person to approve it.
   */
  async composeReply(ctx: {
    organizationId: string;
    leadId: string;
    company: WriterContext['company'];
    contactName: string;
    category: string;
    replyText: string;
    replySubject: string | null;
    thread: { from: 'us' | 'them'; subject: string | null; body: string }[];
    bookingUrl: string;
    channel: 'EMAIL' | 'WHATSAPP';
  }): Promise<ComposedMessage> {
    const senderName = outreachConfig().fromName;
    const subject = ctx.replySubject ? (/^re:/i.test(ctx.replySubject) ? ctx.replySubject : `Re: ${ctx.replySubject}`) : `Re: ${ctx.company.name}`;
    const first = firstName(ctx.contactName);
    const ensureLink = (body: string) => (body.includes(ctx.bookingUrl) ? body : `${body.trim()}\n\nYou can pick a time that suits you here: ${ctx.bookingUrl}`);

    if (this.llm.enabled) {
      try {
        const out = await this.agentRuns.run(ctx.organizationId, 'reply-writer', { leadId: ctx.leadId, category: ctx.category }, () =>
          this.llm.structured({
            system: `You write replies for Bizaffix (services: ${Object.values(BIZAFFIX_SERVICES).join(', ')}) to prospects who answered our outreach.
Goal: move the conversation to a short call.
- Answer exactly what they said or asked, briefly and honestly. Never invent prices, timelines, clients, results or availability.
- For pricing questions: say it depends on scope and you can give a clear estimate after a quick call.
- Invite them to book a 30-minute call using this exact link on its own line: ${ctx.bookingUrl}
- Warm, human, concise: 40-110 words, plain text, no emojis, no marketing fluff. Greet "${first}". Sign off with "${senderName}".
- Do not add a subject, signature block, unsubscribe text or postal address.`,
            prompt: [
              `Company: ${ctx.company.name}${ctx.company.website ? ` (${ctx.company.website})` : ''}`,
              (ctx.company.researchData as { summary?: string } | null)?.summary ? `About them: ${(ctx.company.researchData as { summary: string }).summary}` : '',
              `Their reply was classified as: ${ctx.category}`,
              ctx.thread.length ? `Conversation so far (oldest first):\n${ctx.thread.slice(-4).map((m) => `[${m.from === 'us' ? 'Us' : 'Them'}] ${m.body.slice(0, 1200)}`).join('\n---\n')}` : '',
              `Their latest message:\n${ctx.replyText.slice(0, 3000)}`,
            ]
              .filter(Boolean)
              .join('\n\n'),
            schema: z.object({ body: z.string().describe('Plain-text reply body including greeting and sign-off') }),
            effort: 'low',
            maxTokens: 3000,
          }),
        );
        return { subject: ctx.channel === 'EMAIL' ? subject : null, body: ensureLink(out.body), generatedBy: 'llm' };
      } catch (e) {
        this.logger.warn(`Reply writer failed, using the fallback template: ${(e as Error).message}`);
      }
    }
    const body =
      ctx.category === 'QUESTION'
        ? `Hi ${first},\n\nThanks for getting back to me, good question. The honest answer depends a little on your setup, so the quickest way is a short call where I can walk you through it and give you a clear estimate.\n\nYou can pick a time that suits you here: ${ctx.bookingUrl}\n\nBest,\n${senderName}`
        : `Hi ${first},\n\nGreat to hear from you, thanks! The easiest next step is a quick 30-minute call to look at ${ctx.company.name} together and agree what would help most.\n\nYou can pick a time that suits you here: ${ctx.bookingUrl}\n\nBest,\n${senderName}`;
    return { subject: ctx.channel === 'EMAIL' ? subject : null, body, generatedBy: 'template' };
  }

  /** Used when no LLM is configured or the AI call failed. */
  private fallback(ctx: WriterContext, vars: TemplateVars, followUpSubject: string | null): ComposedMessage {
    const hook = String(vars.auditHook || '') || `I came across ${ctx.company.name} and had a couple of ideas to help you win more customers online.`;
    const body =
      ctx.stepIndex === 0
        ? `Hi {{firstName}},\n\n${hook}\n\nWould it be useful if I sent over the full findings? No cost, just a few practical fixes.\n\nBest,\n{{senderName}}`
        : ctx.stepIndex === 1
          ? `Hi {{firstName}},\n\nJust bringing this back to the top of your inbox. Happy to send the short list of fixes for {{domain}} if helpful.\n\nBest,\n{{senderName}}`
          : `Hi {{firstName}},\n\nI'll stop here so I don't crowd your inbox. If improving {{company}}'s website or lead flow becomes a priority, just reply and I'll send the details.\n\nBest,\n{{senderName}}`;
    return {
      subject: ctx.variant.subject?.trim()
        ? renderTemplate(ctx.variant.subject, vars)
        : ctx.stepIndex > 0 && followUpSubject
          ? followUpSubject
          : `Quick idea for ${ctx.company.name}`,
      body: renderTemplate(body, vars),
      generatedBy: 'template',
    };
  }
}
