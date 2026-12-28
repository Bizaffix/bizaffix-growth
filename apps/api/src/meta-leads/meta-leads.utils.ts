import { createHmac, timingSafeEqual } from 'node:crypto';

/** Verifies Meta's X-Hub-Signature-256 header ("sha256=<hex hmac>") against the raw request body. */
export function verifyMetaSignature(appSecret: string, rawBody: Buffer | undefined, header: string | undefined): boolean {
  if (!appSecret || !rawBody || !header?.startsWith('sha256=')) return false;
  const expected = Buffer.from(`sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`);
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/* ---------------- Webhook payload ---------------- */

export interface MetaWebhookBody {
  object?: string;
  entry?: {
    id?: string;
    changes?: { field?: string; value?: { leadgen_id?: string | number; page_id?: string | number; form_id?: string | number; ad_id?: string | number } }[];
  }[];
}

export interface LeadgenEvent {
  leadgenId: string;
  pageId: string;
  formId: string | null;
  adId: string | null;
}

/** Pulls the `leadgen` changes out of a Page webhook delivery (one delivery can batch several). */
export function extractLeadgenEvents(body: MetaWebhookBody | null | undefined): LeadgenEvent[] {
  const out: LeadgenEvent[] = [];
  if (!body || body.object !== 'page') return out;
  const seen = new Set<string>();
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== 'leadgen') continue;
      const v = change.value ?? {};
      const leadgenId = v.leadgen_id != null ? String(v.leadgen_id) : '';
      const pageId = String(v.page_id ?? entry.id ?? '');
      if (!/^\d{1,40}$/.test(leadgenId) || seen.has(leadgenId)) continue;
      seen.add(leadgenId);
      out.push({ leadgenId, pageId, formId: v.form_id != null ? String(v.form_id) : null, adId: v.ad_id != null ? String(v.ad_id) : null });
    }
  }
  return out;
}

/* ---------------- Lead field mapping ---------------- */

/** A lead as returned by the Graph API: GET /<leadgen_id>?fields=field_data,platform,... */
export interface MetaLeadData {
  id: string;
  created_time?: string;
  form_id?: string;
  ad_id?: string;
  /** "fb" or "ig" */
  platform?: string;
  field_data?: { name: string; values?: string[] }[];
}

export type MetaLeadSource = 'facebook_lead_ad' | 'instagram_lead_ad';

export interface MappedMetaLead {
  source: MetaLeadSource;
  platformLabel: 'Facebook' | 'Instagram';
  company: { name: string; website?: string; city?: string; country?: string; phone?: string };
  contact: { name: string; title?: string; email?: string; phone?: string };
  /** True when the website was guessed from a business email address. */
  websiteFromEmail: boolean;
  notes: string;
}

/** Mailbox providers: an address here says nothing about the person's company website. */
export const FREE_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'hotmail.com', 'hotmail.co.uk', 'outlook.com', 'live.com', 'msn.com',
  'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.net', 'mail.com', 'zoho.com', 'yandex.com', 'yandex.ru',
  'qq.com', '163.com', 'rediffmail.com', 'facebook.com', 'privaterelay.appleid.com',
]);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

const ALIASES = {
  fullName: ['full_name', 'name'],
  firstName: ['first_name'],
  lastName: ['last_name'],
  email: ['work_email', 'email', 'email_address'],
  phone: ['work_phone_number', 'phone_number', 'phone', 'mobile_number'],
  company: ['company_name', 'company', 'business_name', 'organization', 'organisation'],
  title: ['job_title', 'title', 'position'],
  website: ['website', 'company_website', 'website_url'],
  city: ['city'],
  country: ['country'],
} as const;

/**
 * Turns Meta's field_data into our lead shape. Standard questions (name, email, phone, company...)
 * fill the company and contact; every other answer is kept in the lead's notes.
 */
export function mapMetaLead(lead: MetaLeadData): MappedMetaLead {
  const fields = new Map<string, string>();
  const labels = new Map<string, string>();
  for (const f of lead.field_data ?? []) {
    const value = (f.values ?? []).map((v) => String(v).trim()).filter(Boolean).join(', ');
    if (!f.name || !value) continue;
    const k = key(f.name);
    if (!fields.has(k)) {
      fields.set(k, value);
      labels.set(k, f.name);
    }
  }
  const used = new Set<string>();
  const take = (names: readonly string[]) => {
    for (const n of names) {
      const v = fields.get(n);
      if (v) {
        used.add(n);
        return v;
      }
    }
    return undefined;
  };

  const rawEmail = take(ALIASES.email)?.toLowerCase();
  const email = rawEmail && EMAIL_RE.test(rawEmail) ? rawEmail : undefined;
  const phone = take(ALIASES.phone);
  const first = take(ALIASES.firstName);
  const last = take(ALIASES.lastName);
  const fullName = take(ALIASES.fullName) ?? [first, last].filter(Boolean).join(' ');
  const companyName = take(ALIASES.company);
  const title = take(ALIASES.title);
  const city = take(ALIASES.city);
  const country = take(ALIASES.country);

  let website = take(ALIASES.website);
  if (website && !/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(\/\S*)?$/i.test(website.replace(/^https?:\/\//i, ''))) website = undefined;
  let websiteFromEmail = false;
  const emailDomain = email?.split('@')[1];
  if (!website && emailDomain && !FREE_MAIL.has(emailDomain)) {
    website = emailDomain;
    websiteFromEmail = true;
  }

  const isInstagram = (lead.platform ?? '').toLowerCase().startsWith('ig') || (lead.platform ?? '').toLowerCase() === 'instagram';
  const platformLabel = isInstagram ? 'Instagram' : 'Facebook';
  const contactName = fullName || (email ? email.split('@')[0] : '') || `${platformLabel} lead`;

  const notes: string[] = [`${platformLabel} lead form${lead.created_time ? `, submitted ${lead.created_time}` : ''} (Meta lead ${lead.id}${lead.form_id ? `, form ${lead.form_id}` : ''}).`];
  if (rawEmail && !email) notes.push(`Email as typed (not valid): ${rawEmail}`);
  if (websiteFromEmail) notes.push(`Website ${website} is assumed from the email address.`);
  for (const [k, v] of fields) if (!used.has(k)) notes.push(`${labels.get(k)}: ${v}`);

  return {
    source: isInstagram ? 'instagram_lead_ad' : 'facebook_lead_ad',
    platformLabel,
    company: {
      name: clip(companyName || contactName, 200),
      ...(website && { website: clip(website, 500) }),
      ...(city && { city: clip(city, 500) }),
      ...(country && { country: clip(country, 500) }),
      // The phone belongs to the company only when the form asked for a company.
      ...(companyName && phone && { phone: clip(phone, 500) }),
    },
    contact: {
      name: clip(contactName, 200),
      ...(title && { title: clip(title, 500) }),
      ...(email && { email }),
      ...(phone && { phone: clip(phone, 500) }),
    },
    websiteFromEmail,
    notes: clip(notes.join('\n'), 10000),
  };
}
