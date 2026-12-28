import type {
  AuditAiSummary,
  AuditFinding,
  AuditScores,
  AuditStatus,
  Channel,
  EnrollmentStatus,
  LeadPriority,
  LeadStage,
  MessageStatus,
  RecommendedService,
  ReplyClass,
  Role,
  SequenceStatus,
  TechItem,
} from '@bizaffix/shared';

export interface Me {
  id: string;
  name: string;
  email: string;
  role: Role;
  organization: { id: string; name: string };
}

export interface CompanySummary {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  industry: string | null;
  country: string | null;
  city: string | null;
  /** Where the company first came from: manual, google_maps, website... */
  source: string;
}

export interface Lead {
  id: string;
  stage: LeadStage;
  priority: LeadPriority;
  score: number | null;
  dealValue: string | null;
  currency: string;
  interestedService: string | null;
  notes: string | null;
  /** Source and time of the latest enquiry the person sent themselves (website, compass). */
  lastInboundSource: string | null;
  lastInboundAt: string | null;
  createdAt: string;
  updatedAt: string;
  company: CompanySummary;
  owner: { id: string; name: string } | null;
}

export interface Activity {
  id: string;
  type: string;
  content: string;
  actorType: 'USER' | 'AGENT' | 'SYSTEM';
  actorId: string | null;
  createdAt: string;
  lead?: { id: string; company: { name: string } } | null;
}

export interface Contact {
  id: string;
  name: string;
  title: string | null;
  email: string | null;
  phone: string | null;
  linkedinUrl: string | null;
  doNotContact: boolean;
  whatsappOptIn: boolean;
}

export interface CompanyResearch {
  summary: string;
  industry: string;
  servicesOffered: string[];
  targetCustomers: string;
  estimatedSize: string;
  locations: string[];
  likelyNeeds: { service: string; reason: string }[];
  talkingPoints: string[];
  emails: string[];
  phones: string[];
  socialLinks: Record<string, string>;
  technologies: string[];
  pagesAnalyzed: string[];
  generatedBy: 'llm' | 'rules';
}

export interface LeadDetail extends Omit<Lead, 'company'> {
  qualification: { reasons: string[]; breakdown: Record<string, number> } | null;
  qualifiedAt: string | null;
  company: CompanySummary & {
    researchData: CompanyResearch | null;
    researchedAt: string | null;
    placeRating: number | null;
    placeReviewCount: number | null;
    source: string;
    phone: string | null;
    size: string | null;
    description: string | null;
    contacts: Contact[];
    audits: { id: string; url: string; status: AuditStatus; overallScore: number | null; createdAt: string }[];
  };
  activities: Activity[];
}

export interface AuditListItem {
  id: string;
  url: string;
  status: AuditStatus;
  overallScore: number | null;
  createdAt: string;
  completedAt: string | null;
  company: { id: string; name: string } | null;
}

export interface Audit extends AuditListItem {
  error: string | null;
  scores: AuditScores | null;
  findings: AuditFinding[] | null;
  recommendedServices: RecommendedService[] | null;
  aiSummary: AuditAiSummary | null;
  /** null for audits run before stack detection existed. */
  techStack: TechItem[] | null;
  company: { id: string; name: string; leads: { id: string }[] } | null;
}

export interface Overview {
  totals: {
    leads: number;
    newLeads30d: number;
    qualified: number;
    interested: number;
    meetingsBooked: number;
    won: number;
    revenueWon: number;
    auditsCompleted: number;
    avgAuditScore: number | null;
  };
  recentActivity: Activity[];
}

export interface AgentRun {
  id: string;
  agent: string;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

/* ---------------- Outreach (Release 2) ---------------- */

export interface SequenceVariant {
  id?: string;
  label: string;
  subject: string | null;
  body: string | null;
  aiInstructions: string | null;
  waTemplateName: string | null;
  waLanguage: string | null;
  waParams: string[] | null;
  weight: number;
}

export interface SequenceStep {
  id?: string;
  position?: number;
  channel: Channel;
  delayDays: number;
  variants: SequenceVariant[];
}

export interface VariantStats {
  sent: number;
  opened: number;
  replied: number;
  interested: number;
  bounced: number;
}

export interface Sequence {
  id: string;
  name: string;
  description: string | null;
  status: SequenceStatus;
  stopOnReply: boolean;
  createdAt: string;
  steps: SequenceStep[];
  stats: {
    enrollments: Partial<Record<EnrollmentStatus, number>>;
    pendingApproval: number;
    variants: Record<string, VariantStats>;
  };
}

export interface SequenceListItem {
  id: string;
  name: string;
  description: string | null;
  status: SequenceStatus;
  createdAt: string;
  createdBy: { name: string } | null;
  _count: { steps: number };
  enrollments: Partial<Record<EnrollmentStatus, number>>;
  sent: number;
  replied: number;
  interested: number;
}

export interface Enrollment {
  id: string;
  status: EnrollmentStatus;
  currentStep: number;
  nextRunAt: string | null;
  stoppedReason: string | null;
  createdAt: string;
  sequence: { id: string; name: string; _count: { steps: number } };
  lead: { id: string; stage: LeadStage; company: { name: string } };
  contact: { id: string; name: string; email: string | null; phone: string | null };
}

export interface OutreachMessage {
  id: string;
  kind: 'sequence' | 'reply';
  replyTo: { id: string; subject: string | null; body: string; address: string; classification: ReplyClass | null; sentAt: string | null } | null;
  channel: Channel;
  direction: 'OUTBOUND' | 'INBOUND';
  status: MessageStatus;
  address: string;
  subject: string | null;
  body: string;
  generatedBy: string | null;
  scheduledAt: string | null;
  /** For a scheduled message: when it is expected to go out. Null while it is on hold. */
  expectedSendAt: string | null;
  /** For a scheduled message: why it will not send until something changes. */
  holdReason: string | null;
  sentAt: string | null;
  openedAt: string | null;
  openCount: number;
  repliedAt: string | null;
  replyClass: ReplyClass | null;
  classification: ReplyClass | null;
  classificationReason: string | null;
  error: string | null;
  createdAt: string;
  lead: { id: string; stage: LeadStage; score: number | null; company: { name: string; domain: string | null } } | null;
  contact: { id: string; name: string; title: string | null } | null;
  step: { position: number } | null;
  variant: { label: string } | null;
  enrollment: { id: string; status: EnrollmentStatus; sequence: { id: string; name: string } } | null;
}

export interface OutreachStatus {
  email: { configured: boolean; from: string | null; host: string | null };
  inbox: { configured: boolean; host: string | null; lastSyncAt: string | null; lastError: string | null };
  whatsapp: { configured: boolean; webhookUrl: string };
  ai: boolean;
  limits: {
    dailyLimit: number;
    sentLast24h: number;
    perMinute: number;
    sendHours: [number, number];
    sendDays: number[];
    timezone: string;
    inWindowNow: boolean;
  };
  trackOpens: boolean;
  counts: { pendingApproval: number; queued: number; replies7d: number };
  warnings: string[];
}

export interface Meeting {
  id: string;
  startsAt: string;
  endsAt: string;
  status: 'BOOKED' | 'CANCELLED';
  attendeeName: string;
  attendeeEmail: string;
  notes: string | null;
  lead: { id: string; stage: LeadStage; company: { name: string } };
}
