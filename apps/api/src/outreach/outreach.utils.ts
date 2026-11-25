import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ReplyClass } from '@bizaffix/shared';

/* ---------------- Templates ---------------- */

export type TemplateVars = Record<string, string | number | null | undefined>;

/** Replaces {{placeholder}} with values; unknown or empty placeholders become "". */
export function renderTemplate(template: string, vars: TemplateVars): string {
  return template
    .replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => {
      const v = vars[k];
      return v == null ? '' : String(v);
    })
    .replace(/[ \t]+\n/g, '\n');
}

export function firstName(fullName: string | null | undefined): string {
  if (!fullName) return 'there';
  // Generic contacts created from a company's public email ("Acme team") have no first name.
  if (/\bteam\b|^info$|^contact$/i.test(fullName)) return 'there';
  return fullName.trim().split(/\s+/)[0] || 'there';
}

/** Plain text -> minimal, safe HTML (paragraphs and line breaks). */
export function textToHtml(text: string): string {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 12px">${p.replace(/\n/g, '<br>')}</p>`)
    .join('');
}

/* ---------------- A/B variants ---------------- */

export interface VariantLike {
  id: string;
  weight: number;
}

/**
 * Picks the variant that is most "behind" its share (sent / weight), so variants stay balanced
 * even with few sends. Ties are broken randomly.
 */
export function pickVariant<T extends VariantLike>(variants: T[], sentCounts: Record<string, number>, rand = Math.random): T | null {
  const usable = variants.filter((v) => v.weight > 0);
  if (!usable.length) return variants[0] ?? null;
  let best: T[] = [];
  let bestRatio = Infinity;
  for (const v of usable) {
    const ratio = (sentCounts[v.id] ?? 0) / v.weight;
    if (ratio < bestRatio - 1e-9) {
      best = [v];
      bestRatio = ratio;
    } else if (Math.abs(ratio - bestRatio) < 1e-9) {
      best.push(v);
    }
  }
  return best[Math.floor(rand() * best.length)] ?? null;
}

/* ---------------- Replies ---------------- */

/** Keeps only the new part of a reply: drops quoted history ("On ... wrote:", "> ..." lines, Outlook headers). */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (/^On .{4,200}wrote:\s*$/i.test(line.trim())) break;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(line.trim())) break;
    if (/^From:\s.+/i.test(line.trim()) && out.length > 0) break;
    if (/^_{5,}$/.test(line.trim())) break;
    if (line.startsWith('>')) continue;
    out.push(line);
  }
  return out.join('\n').trim();
}

export interface InboundSignals {
  from: string;
  subject: string;
  text: string;
  autoSubmitted?: boolean;
  isDeliveryReport?: boolean;
}

/** Deterministic reply classifier, used when no LLM is configured and as a guard for obvious cases. */
export function classifyReplyByRules(m: InboundSignals): { category: ReplyClass; reason: string } {
  const from = m.from.toLowerCase();
  const subject = m.subject.toLowerCase();
  const text = m.text.toLowerCase();

  if (m.isDeliveryReport || /mailer-daemon|postmaster/.test(from) || /undeliver|delivery (status|failure)|returned mail|failure notice|mail delivery failed/.test(subject)) {
    return { category: 'BOUNCE', reason: 'Delivery failure notice from the mail server.' };
  }
  if (m.autoSubmitted || /out of (the )?office|automatic reply|auto(matic)?[- ]?reply|on (annual )?leave|on vacation|away from (the )?office/.test(subject + ' ' + text.slice(0, 400))) {
    return { category: 'OUT_OF_OFFICE', reason: 'Automatic out-of-office reply.' };
  }
  if (/^\s*(stop|unsubscribe)\s*\.?\s*$/.test(text) || /unsubscribe|remove me|take me off|stop (emailing|contacting|messaging)|opt[ -]?out|do not (contact|email)/.test(text)) {
    return { category: 'UNSUBSCRIBE', reason: 'Asked not to be contacted again.' };
  }
  if (/wrong person|not the right person|no longer (works?|with)|left the company/.test(text)) {
    return { category: 'WRONG_PERSON', reason: 'Says they are not the right contact.' };
  }
  if (/not interested|no,? thanks|no thank you|not a (good )?fit|not looking|we('| a)re (all )?good|not at this time|not right now/.test(text)) {
    return { category: 'NOT_INTERESTED', reason: 'Declined.' };
  }
  if (/interested|let'?s (talk|chat|connect)|book a|schedule|set up a (call|meeting)|available (on|for)|sounds (good|great)|tell me more|send (me|over)|call me|happy to (talk|chat)/.test(text)) {
    return { category: 'INTERESTED', reason: 'Positive reply or asked to talk.' };
  }
  if (/\?/.test(text) || /pricing|price|cost|quote|how much/.test(text)) {
    return { category: 'QUESTION', reason: 'Asked a question.' };
  }
  return { category: 'OTHER', reason: 'Could not tell the intent from the text.' };
}

/* ---------------- Signed links (unsubscribe, open pixel) ---------------- */

function secret(): string {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not set');
  return s;
}

function sign(purpose: string, id: string): string {
  return createHmac('sha256', secret()).update(`${purpose}:${id}`).digest('base64url').slice(0, 22);
}

export function makeToken(purpose: 'unsub' | 'open' | 'book', id: string): string {
  return `${id}.${sign(purpose, id)}`;
}

/** Returns the id inside a valid token, or null. */
export function readToken(purpose: 'unsub' | 'open' | 'book', token: string): string | null {
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const id = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(sign(purpose, id));
  return given.length === expected.length && timingSafeEqual(given, expected) ? id : null;
}

/* ---------------- Addresses ---------------- */

export const normalizeEmail = (e: string) => e.trim().toLowerCase();

/**
 * Normalizes a phone number to E.164 ("+447700900123"). The number must include the country code
 * ("+44 7700 900123" or "0044..."); local numbers starting with a single 0 are rejected.
 */
export function toE164(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let p = phone.trim().replace(/[\s().-]/g, '');
  if (p.startsWith('00')) p = `+${p.slice(2)}`;
  if (!p.startsWith('+')) return null;
  const digits = p.slice(1);
  return /^[1-9]\d{6,14}$/.test(digits) ? `+${digits}` : null;
}

/** Message-ID values like "<abc@x.com>" in a header or a raw message source. */
export function extractMessageIds(text: string): string[] {
  return [...new Set(text.match(/<[^<>\s@]+@[^<>\s]+>/g) ?? [])];
}
