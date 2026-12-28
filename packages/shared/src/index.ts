/**
 * Shared constants and types used by both the API and the web app.
 * Keep this package dependency-free so it can be imported anywhere.
 */

export const LEAD_STAGES = [
  'DISCOVERED',
  'QUALIFIED',
  'OUTREACH',
  'INTERESTED',
  'MEETING_BOOKED',
  'PROPOSAL',
  'NEGOTIATION',
  'WON',
  'LOST',
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const LEAD_STAGE_LABELS: Record<LeadStage, string> = {
  DISCOVERED: 'Discovered',
  QUALIFIED: 'Qualified',
  OUTREACH: 'Outreach',
  INTERESTED: 'Interested',
  MEETING_BOOKED: 'Meeting booked',
  PROPOSAL: 'Proposal',
  NEGOTIATION: 'Negotiation',
  WON: 'Won',
  LOST: 'Lost',
};

export const LEAD_PRIORITIES = ['HIGH', 'MEDIUM', 'LOW'] as const;
export type LeadPriority = (typeof LEAD_PRIORITIES)[number];

/** Where a lead came from, grouped for the CRM's Source column and filter. `sources` are the stored values. */
export const LEAD_SOURCE_GROUPS = [
  { key: 'website', label: 'Website contact form', sources: ['website'] },
  { key: 'compass', label: 'Bizaffix Compass', sources: ['compass'] },
  { key: 'meta', label: 'Facebook / Instagram lead form', sources: ['facebook_lead_ad', 'instagram_lead_ad'] },
  { key: 'generation', label: 'Lead Generation', sources: ['google_maps', 'openstreetmap', 'npi_registry'] },
  { key: 'audit', label: 'Website audit', sources: ['website_audit'] },
  { key: 'manual', label: 'Manual', sources: ['manual'] },
  { key: 'api', label: 'API', sources: ['api'] },
] as const;
export const LEAD_SOURCE_KEYS = LEAD_SOURCE_GROUPS.map((g) => g.key) as [LeadSourceKey, ...LeadSourceKey[]];
export type LeadSourceKey = (typeof LEAD_SOURCE_GROUPS)[number]['key'];
/** Sources where the person wrote to us themselves. */
export const INBOUND_SOURCE_KEYS: readonly LeadSourceKey[] = ['website', 'compass', 'meta'];

export function leadSourceGroup(source: string | null | undefined) {
  return LEAD_SOURCE_GROUPS.find((g) => (g.sources as readonly string[]).includes(source ?? ''));
}
/** Plain name for a stored source; an unknown one is shown as it is, without underscores. */
export function leadSourceLabel(source: string | null | undefined): string {
  return leadSourceGroup(source)?.label ?? (source ? source.replace(/_/g, ' ') : '—');
}

export const ROLES = ['ADMIN', 'SALES', 'VIEWER'] as const;
export type Role = (typeof ROLES)[number];

/* ---------------- Website audit ---------------- */

export const AUDIT_CATEGORIES = [
  'performance',
  'seo',
  'security',
  'accessibility',
  'mobile',
  'technical',
  'content',
  'images',
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_CATEGORY_LABELS: Record<AuditCategory, string> = {
  performance: 'Performance',
  seo: 'SEO',
  security: 'Security',
  accessibility: 'Accessibility',
  mobile: 'Mobile',
  technical: 'Technical',
  content: 'Content',
  images: 'Images',
};

export type Severity = 'critical' | 'warning' | 'info';

export interface AuditFinding {
  category: AuditCategory;
  severity: Severity;
  title: string;
  detail: string;
  recommendation: string;
}

export type AuditScores = Partial<Record<AuditCategory, number | null>>;

export type AuditStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';

/** Services Bizaffix can recommend from audit findings. */
export const BIZAFFIX_SERVICES = {
  WEBSITE_REDESIGN: 'Website Redesign & Development',
  PERFORMANCE: 'Performance Optimization',
  SEO: 'SEO Services',
  SECURITY: 'Security Hardening',
  ACCESSIBILITY: 'Accessibility (WCAG) Remediation',
  CONTENT: 'Content & Conversion Optimization',
  AI_AUTOMATION: 'AI Chatbot & Automation',
} as const;
export type BizaffixServiceKey = keyof typeof BIZAFFIX_SERVICES;

export interface RecommendedService {
  key: BizaffixServiceKey;
  name: string;
  reason: string;
}

/** Technology detected on an audited website (Website Audit → "Built with"). */
export type TechCategory =
  | 'CMS'
  | 'Site builder'
  | 'Ecommerce'
  | 'Page builder'
  | 'JS framework'
  | 'JS library'
  | 'CSS framework'
  | 'Language'
  | 'Web server'
  | 'Hosting'
  | 'CDN'
  | 'Analytics'
  | 'Tag manager'
  | 'Marketing'
  | 'SEO'
  | 'Performance'
  | 'Live chat'
  | 'Booking'
  | 'Forms'
  | 'Payments'
  | 'Security'
  | 'Fonts';

export interface TechItem {
  name: string;
  category: TechCategory;
  version?: string;
  /** How it was detected, e.g. "generator tag", "server header". */
  evidence: string;
}

export interface AuditAiSummary {
  executiveSummary: string;
  topPriorities: string[];
  outreachHook: string;
}

/* ---------------- Outreach (Release 2) ---------------- */

export const CHANNELS = ['EMAIL', 'WHATSAPP'] as const;
export type Channel = (typeof CHANNELS)[number];

export const SEQUENCE_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED'] as const;
export type SequenceStatus = (typeof SEQUENCE_STATUSES)[number];

export const ENROLLMENT_STATUSES = ['ACTIVE', 'PAUSED', 'REPLIED', 'COMPLETED', 'STOPPED', 'UNSUBSCRIBED', 'BOUNCED'] as const;
export type EnrollmentStatus = (typeof ENROLLMENT_STATUSES)[number];

export const MESSAGE_STATUSES = ['PENDING_APPROVAL', 'QUEUED', 'SENDING', 'SENT', 'FAILED', 'REJECTED', 'RECEIVED'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export const MESSAGE_STATUS_LABELS: Record<MessageStatus, string> = {
  PENDING_APPROVAL: 'Needs approval',
  QUEUED: 'Scheduled',
  SENDING: 'Sending',
  SENT: 'Sent',
  FAILED: 'Failed',
  REJECTED: 'Rejected',
  RECEIVED: 'Reply',
};

export const REPLY_CLASSES = [
  'INTERESTED',
  'QUESTION',
  'NOT_INTERESTED',
  'OUT_OF_OFFICE',
  'UNSUBSCRIBE',
  'WRONG_PERSON',
  'BOUNCE',
  'OTHER',
] as const;
export type ReplyClass = (typeof REPLY_CLASSES)[number];

export const REPLY_CLASS_LABELS: Record<ReplyClass, string> = {
  INTERESTED: 'Interested',
  QUESTION: 'Question',
  NOT_INTERESTED: 'Not interested',
  OUT_OF_OFFICE: 'Out of office',
  UNSUBSCRIBE: 'Unsubscribe',
  WRONG_PERSON: 'Wrong person',
  BOUNCE: 'Bounced',
  OTHER: 'Other',
};

/** Placeholders usable in subject/body templates and WhatsApp template params. */
export const OUTREACH_PLACEHOLDERS = {
  company: 'Company name',
  firstName: 'Contact first name (or "there")',
  contactName: 'Contact full name',
  website: 'Company website',
  domain: 'Company domain',
  city: 'Company city',
  industry: 'Company industry',
  auditScore: 'Latest website audit score',
  auditHook: 'AI outreach hook from the latest audit',
  senderName: 'Your name (sender)',
} as const;
export type OutreachPlaceholder = keyof typeof OUTREACH_PLACEHOLDERS;

/* ---------------- Integrations: outgoing webhook events ---------------- */

export const WEBHOOK_EVENTS = {
  'lead.created': 'A new lead was added (manual, Autopilot, Lead Generation, API, Meta)',
  'lead.stage_changed': 'A lead moved to another pipeline stage',
  'reply.received': 'A lead replied (any type)',
  'reply.interested': 'A lead replied Interested or asked a Question',
  'email.sent': 'An outreach email or reply was sent',
  'meeting.booked': 'A lead booked a meeting',
  'meeting.cancelled': 'A meeting was cancelled',
  'website.down': 'A monitored website went down (with the exact fault)',
  'website.up': 'A monitored website is back up',
  'website.ssl_expiring': 'A website SSL certificate expires soon',
  'website.audit_completed': 'The daily website audit finished',
  'autopilot.run_completed': 'An Autopilot search finished',
} as const;
export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;

/** US states, DC and territories as used by the NPI Registry (two-letter USPS codes). */
export const US_STATES = [
  ['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'], ['CA', 'California'],
  ['CO', 'Colorado'], ['CT', 'Connecticut'], ['DE', 'Delaware'], ['DC', 'District of Columbia'], ['FL', 'Florida'],
  ['GA', 'Georgia'], ['HI', 'Hawaii'], ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'],
  ['IA', 'Iowa'], ['KS', 'Kansas'], ['KY', 'Kentucky'], ['LA', 'Louisiana'], ['ME', 'Maine'],
  ['MD', 'Maryland'], ['MA', 'Massachusetts'], ['MI', 'Michigan'], ['MN', 'Minnesota'], ['MS', 'Mississippi'],
  ['MO', 'Missouri'], ['MT', 'Montana'], ['NE', 'Nebraska'], ['NV', 'Nevada'], ['NH', 'New Hampshire'],
  ['NJ', 'New Jersey'], ['NM', 'New Mexico'], ['NY', 'New York'], ['NC', 'North Carolina'], ['ND', 'North Dakota'],
  ['OH', 'Ohio'], ['OK', 'Oklahoma'], ['OR', 'Oregon'], ['PA', 'Pennsylvania'], ['RI', 'Rhode Island'],
  ['SC', 'South Carolina'], ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'], ['UT', 'Utah'],
  ['VT', 'Vermont'], ['VA', 'Virginia'], ['WA', 'Washington'], ['WV', 'West Virginia'], ['WI', 'Wisconsin'],
  ['WY', 'Wyoming'], ['AS', 'American Samoa'], ['GU', 'Guam'], ['MP', 'Northern Mariana Islands'],
  ['PR', 'Puerto Rico'], ['VI', 'U.S. Virgin Islands'],
] as const satisfies readonly (readonly [string, string])[];
export type UsStateCode = (typeof US_STATES)[number][0];
export const US_STATE_CODES = US_STATES.map(([code]) => code) as UsStateCode[];
