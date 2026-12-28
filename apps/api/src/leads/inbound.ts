import { z } from 'zod';
import { FREE_MAIL } from '../meta-leads/meta-leads.utils';
import { CreateLeadInput, CreateLeadSchema } from './leads.schemas';

/** Stages a lead leaves for Interested when the person writes to us. Later stages stay as they are. */
const PRE_INTEREST = ['DISCOVERED', 'QUALIFIED', 'OUTREACH'];

/**
 * What an enquiry changes on the open lead it joins. Only empty fields are filled: what a person
 * typed in the app is never overwritten.
 */
export function repeatEnquiryChanges(
  lead: { stage: string; interestedService: string | null },
  contact: { name: string; phone: string | null; consentSource: string | null } | null,
  input: CreateLeadInput,
  consentSource?: string,
) {
  const form = input.contact;
  return {
    toInterested: PRE_INTEREST.includes(lead.stage),
    interestedService: !lead.interestedService && input.interestedService ? input.interestedService : undefined,
    contact: contact && {
      ...(!contact.phone && form?.phone && { phone: form.phone }),
      ...(!contact.consentSource && consentSource && { consentSource }),
    },
    /** A line for the timeline when the form's name is not the saved one. */
    nameNote: contact && form && contact.name.trim().toLowerCase() !== form.name.trim().toLowerCase() ? `The contact is saved as ${contact.name}.` : undefined,
  };
}

/**
 * Enquiries people send themselves: the website's contact forms and Bizaffix Compass. Unlike
 * POST /v1/leads they describe a person, not a company, so the company is worked out here.
 */
const text = (max: number) => z.string().trim().max(max).optional();

export const InboundLeadSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.email().max(200),
  phone: text(60),
  company: text(200),
  message: text(5000),
  /** The page the form was on, e.g. /services/growth. */
  page: text(200),
  service: text(200),
  source: z.string().trim().min(1).max(50).default('website'),
  /** False when the website could not confirm the address with an email code. */
  emailVerified: z.boolean().optional(),
});
export type InboundLead = z.infer<typeof InboundLeadSchema>;

/** What the Compass service posts to its LEAD_WEBHOOK_URL. Its assessment and transcript are not kept. */
export const CompassLeadSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.email().max(200),
  phone: text(60),
  company: text(200),
  note: text(1000),
  problemSummary: text(2000),
  recommendedServices: z.array(z.string().trim().max(200)).max(20).optional(),
});

export function compassToInbound(c: z.infer<typeof CompassLeadSchema>): InboundLead {
  const services = (c.recommendedServices ?? []).filter(Boolean);
  const message = [c.problemSummary && `Need: ${c.problemSummary}`, services.length && `Recommended: ${services.join(', ')}`, c.note].filter(Boolean).join('\n');
  return { name: c.name, email: c.email, phone: c.phone, company: c.company, message: message.slice(0, 5000), service: services.join(', ').slice(0, 200), source: 'compass' };
}

const SOURCE_LABELS: Record<string, string> = { website: 'Website contact form', compass: 'Bizaffix Compass' };
export const sourceLabel = (source: string) => SOURCE_LABELS[source] ?? source;

export function inboundToLead(i: InboundLead): CreateLeadInput {
  const email = i.email.toLowerCase();
  const domain = email.split('@')[1];
  // A work address tells us the company's website; a Gmail address doesn't.
  const website = domain && !FREE_MAIL.has(domain) ? domain : undefined;
  const notes = [
    `${sourceLabel(i.source)}${i.page ? `, page ${i.page}` : ''}.`,
    i.emailVerified === false && 'The email address was not verified.',
    website && `Website ${website} is assumed from the email address.`,
    i.message,
  ];
  return CreateLeadSchema.parse({
    company: {
      name: i.company || i.name,
      ...(website && { website }),
      // The phone belongs to the company only when the person named one.
      ...(i.company && i.phone && { phone: i.phone }),
    },
    contact: { name: i.name, email, ...(i.phone && { phone: i.phone }) },
    ...(i.service && { interestedService: i.service }),
    notes: notes.filter(Boolean).join('\n'),
    source: i.source,
  });
}
