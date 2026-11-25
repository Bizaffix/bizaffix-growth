'use client';

import { MESSAGE_STATUS_LABELS, REPLY_CLASS_LABELS, type EnrollmentStatus, type MessageStatus, type ReplyClass, type SequenceStatus } from '@bizaffix/shared';
import { Badge } from '@/components/ui';

const MESSAGE_COLORS: Record<MessageStatus, string> = {
  PENDING_APPROVAL: 'bg-amber-100 text-amber-800',
  QUEUED: 'bg-sky-100 text-sky-700',
  SENDING: 'bg-sky-100 text-sky-700',
  SENT: 'bg-emerald-100 text-emerald-700',
  FAILED: 'bg-rose-100 text-rose-700',
  REJECTED: 'bg-slate-100 text-slate-500',
  RECEIVED: 'bg-violet-100 text-violet-700',
};
export const MessageStatusBadge = ({ status }: { status: MessageStatus }) => (
  <Badge className={MESSAGE_COLORS[status]}>{MESSAGE_STATUS_LABELS[status]}</Badge>
);

const REPLY_COLORS: Record<ReplyClass, string> = {
  INTERESTED: 'bg-emerald-100 text-emerald-700',
  QUESTION: 'bg-sky-100 text-sky-700',
  NOT_INTERESTED: 'bg-slate-100 text-slate-600',
  OUT_OF_OFFICE: 'bg-amber-50 text-amber-700',
  UNSUBSCRIBE: 'bg-rose-100 text-rose-700',
  WRONG_PERSON: 'bg-orange-100 text-orange-700',
  BOUNCE: 'bg-rose-100 text-rose-700',
  OTHER: 'bg-slate-100 text-slate-600',
};
export const ReplyBadge = ({ value }: { value: ReplyClass }) => <Badge className={REPLY_COLORS[value]}>{REPLY_CLASS_LABELS[value]}</Badge>;

const ENROLLMENT_COLORS: Record<EnrollmentStatus, string> = {
  ACTIVE: 'bg-sky-100 text-sky-700',
  PAUSED: 'bg-amber-100 text-amber-800',
  REPLIED: 'bg-emerald-100 text-emerald-700',
  COMPLETED: 'bg-slate-100 text-slate-600',
  STOPPED: 'bg-slate-100 text-slate-500',
  UNSUBSCRIBED: 'bg-rose-100 text-rose-700',
  BOUNCED: 'bg-rose-100 text-rose-700',
};
export const EnrollmentBadge = ({ status }: { status: EnrollmentStatus }) => (
  <Badge className={ENROLLMENT_COLORS[status]}>{status.toLowerCase()}</Badge>
);

const SEQUENCE_COLORS: Record<SequenceStatus, string> = {
  DRAFT: 'bg-slate-100 text-slate-600',
  ACTIVE: 'bg-emerald-100 text-emerald-700',
  PAUSED: 'bg-amber-100 text-amber-800',
  ARCHIVED: 'bg-slate-100 text-slate-400',
};
export const SequenceBadge = ({ status }: { status: SequenceStatus }) => (
  <Badge className={SEQUENCE_COLORS[status]}>{status.toLowerCase()}</Badge>
);

export const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '—');

export const DAY_NAMES = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
