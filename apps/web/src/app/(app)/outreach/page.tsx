'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent, type ReactNode } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { AlertTriangle, CalendarCheck, Check, Clock, Inbox, Mail, MessageCircle, PenLine, Plus, RefreshCw, Send, Sparkles, X } from 'lucide-react';
import { api, fetcher } from '@/lib/api';
import { sendTime, timeAgo } from '@/lib/format';
import type { Meeting, OutreachMessage, OutreachStatus, SequenceListItem } from '@/lib/types';
import { Button, Card, EmptyState, ErrorText, Field, Input, PageHeader, Spinner, StageBadge, Textarea } from '@/components/ui';
import { DAY_NAMES, MessageStatusBadge, pct, ReplyBadge, SequenceBadge } from './outreach-ui';

const TABS = [
  { key: 'approvals', label: 'Approvals' },
  { key: 'scheduled', label: 'Scheduled' },
  { key: 'replies', label: 'Replies' },
  { key: 'meetings', label: 'Meetings' },
  { key: 'sent', label: 'Sent' },
  { key: 'sequences', label: 'Sequences' },
  { key: 'setup', label: 'Setup' },
] as const;
type Tab = (typeof TABS)[number]['key'];

function OutreachView() {
  const router = useRouter();
  const params = useSearchParams();
  const tab = (TABS.find((t) => t.key === params.get('tab'))?.key ?? 'approvals') as Tab;
  const { data: status, mutate: refreshStatus } = useSWR<OutreachStatus>('/outreach/status', fetcher, { refreshInterval: 30_000 });

  return (
    <>
      <PageHeader
        title="Outreach"
        description="AI-written emails and WhatsApp messages with automatic follow-ups. You approve each first message; follow-ups stop as soon as a lead replies."
        actions={
          <Link href="/outreach/sequences/new">
            <Button><Plus size={16} /> New sequence</Button>
          </Link>
        }
      />

      {status && !status.email.configured && (
        <Card className="mb-4 flex items-start gap-3 border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <p>
            Email sending isn&apos;t set up yet. You can build sequences and approve messages now; they send once SMTP is added.{' '}
            <Link href="/outreach?tab=setup" className="font-medium underline">See Setup</Link>
          </p>
        </Card>
      )}

      <div className="mb-5 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-slate-200">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => router.replace(`/outreach?tab=${t.key}`)}
            className={clsx(
              '-mb-px flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2 text-sm',
              tab === t.key ? 'border-brand-600 font-medium text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800',
            )}
          >
            {t.label}
            {t.key === 'approvals' && !!status?.counts.pendingApproval && (
              <span className="rounded-full bg-amber-500 px-1.5 text-[11px] font-semibold text-white">{status.counts.pendingApproval}</span>
            )}
            {t.key === 'scheduled' && !!status?.counts.queued && (
              <span className="rounded-full bg-sky-600 px-1.5 text-[11px] font-semibold text-white">{status.counts.queued}</span>
            )}
          </button>
        ))}
      </div>

      {tab === 'approvals' && <Approvals onChange={refreshStatus} />}
      {tab === 'scheduled' && <Scheduled status={status} onChange={refreshStatus} />}
      {tab === 'replies' && <Replies />}
      {tab === 'meetings' && <Meetings />}
      {tab === 'sent' && <Sent />}
      {tab === 'sequences' && <Sequences />}
      {tab === 'setup' && <Setup status={status} onChange={refreshStatus} />}
    </>
  );
}

export default function OutreachPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <OutreachView />
    </Suspense>
  );
}

/* ---------------- Approvals ---------------- */

function Approvals({ onChange }: { onChange: () => void }) {
  const { data, mutate } = useSWR<OutreachMessage[]>('/outreach/messages?status=PENDING_APPROVAL', fetcher, { refreshInterval: 15_000 });
  if (!data) return <Spinner />;
  if (!data.length) {
    return (
      <Card>
        <EmptyState
          title="Nothing to approve"
          description="When a lead enters a sequence, the AI writes the first message and it waits here for you to check, edit and approve."
        />
      </Card>
    );
  }
  const refresh = async () => {
    await mutate();
    onChange();
  };
  return (
    <div className="space-y-4">
      {data.map((m) => (
        <ApprovalCard key={m.id} message={m} onDone={refresh} />
      ))}
    </div>
  );
}

function ApprovalCard({ message: m, onDone }: { message: OutreachMessage; onDone: () => Promise<void> }) {
  const [subject, setSubject] = useState(m.subject ?? '');
  const [body, setBody] = useState(m.body);
  const [busy, setBusy] = useState<'' | 'approve' | 'reject' | 'rewrite'>('');
  const [error, setError] = useState('');

  async function act(kind: 'approve' | 'reject' | 'rewrite') {
    setBusy(kind);
    setError('');
    try {
      if (kind === 'approve') await api(`/outreach/messages/${m.id}/approve`, { method: 'POST', json: { subject, body } });
      if (kind === 'reject') await api(`/outreach/messages/${m.id}/reject`, { method: 'POST' });
      if (kind === 'rewrite') {
        const r = await api<OutreachMessage>(`/outreach/messages/${m.id}/regenerate`, { method: 'POST' });
        setSubject(r.subject ?? '');
        setBody(r.body);
        setBusy('');
        return;
      }
      await onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy('');
    }
  }

  return (
    <Card className="p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            {m.channel === 'EMAIL' ? <Mail size={16} className="text-slate-400" /> : <MessageCircle size={16} className="text-emerald-600" />}
            {m.lead ? (
              <Link href={`/leads/${m.lead.id}`} className="font-medium hover:text-brand-600">{m.lead.company.name}</Link>
            ) : (
              <span className="font-medium">Unknown lead</span>
            )}
            {m.lead && <StageBadge stage={m.lead.stage} />}
            {m.kind === 'reply' && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700">Reply to lead</span>}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            To {m.contact?.name ? `${m.contact.name} · ` : ''}{m.address}
            {m.enrollment && ` · ${m.enrollment.sequence.name}`}
            {m.variant && ` · variant ${m.variant.label}`}
            {m.lead?.score != null && ` · score ${m.lead.score}`}
          </p>
        </div>
        <span className="text-xs text-slate-400">
          {m.generatedBy === 'llm' ? 'Written by AI' : m.generatedBy === 'manual' ? 'Edited' : 'From template'} · {timeAgo(m.createdAt)}
        </span>
      </div>

      {m.replyTo && (
        <div className="mb-4 rounded-lg border-l-4 border-violet-300 bg-violet-50/60 px-4 py-3">
          <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>They wrote{m.replyTo.sentAt ? ` ${timeAgo(m.replyTo.sentAt)}` : ''}:</span>
            {m.replyTo.classification && <ReplyBadge value={m.replyTo.classification} />}
          </div>
          <p className="line-clamp-6 whitespace-pre-wrap text-sm text-slate-700">{m.replyTo.body}</p>
        </div>
      )}

      {m.channel === 'EMAIL' && (
        <Field label="Subject">
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
        </Field>
      )}
      <div className="mt-3">
        <Field
          label="Message"
          hint={
            m.kind === 'reply'
              ? 'Sent as a reply in the same email thread, right after you click Send. Keep the booking link so they can pick a time.'
              : m.channel === 'EMAIL'
                ? 'An unsubscribe link and your postal address are added at the bottom automatically.'
                : undefined
          }
        >
          <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={Math.min(16, Math.max(6, body.split('\n').length + 1))} readOnly={m.channel === 'WHATSAPP' && m.body.startsWith('[Template')} />
        </Field>
      </div>
      <div className="mt-3"><ErrorText>{error}</ErrorText></div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => act('approve')} disabled={!!busy}>
          {m.kind === 'reply' ? <Send size={16} /> : <Check size={16} />}{' '}
          {busy === 'approve' ? (m.kind === 'reply' ? 'Sending…' : 'Approving…') : m.kind === 'reply' ? 'Send reply' : 'Approve & schedule'}
        </Button>
        {m.channel === 'EMAIL' && (
          <Button variant="secondary" onClick={() => act('rewrite')} disabled={!!busy}>
            <Sparkles size={16} /> {busy === 'rewrite' ? 'Rewriting…' : 'Rewrite with AI'}
          </Button>
        )}
        <Button variant="ghost" onClick={() => act('reject')} disabled={!!busy} className="text-rose-600 hover:bg-rose-50">
          <X size={16} /> Reject
        </Button>
      </div>
    </Card>
  );
}

/* ---------------- Scheduled ---------------- */

function Scheduled({ status, onChange }: { status?: OutreachStatus; onChange: () => void }) {
  const { data, mutate } = useSWR<OutreachMessage[]>('/outreach/messages?status=QUEUED&direction=OUTBOUND&take=200', fetcher, { refreshInterval: 30_000 });
  if (!data) return <Spinner />;
  if (!data.length) {
    return (
      <Card>
        <EmptyState
          title="Nothing scheduled"
          description="Approved messages and automatic follow-ups wait here until they are sent. You can still edit or cancel them."
        />
      </Card>
    );
  }
  const refresh = async () => {
    await mutate();
    onChange();
  };
  const l = status?.limits;
  const days = l && (l.sendDays.length === 7 ? 'every day' : l.sendDays.join() === '1,2,3,4,5' ? 'Mon–Fri' : l.sendDays.map((d) => DAY_NAMES[d]).join(', '));
  return (
    <div className="space-y-4">
      {l && (
        <p className="text-sm text-slate-500">
          Messages go out {l.sendHours[0]}:00–{l.sendHours[1]}:00, {days} ({l.timezone} time), up to {l.perMinute} a minute and {l.dailyLimit} a day.{' '}
          {l.inWindowNow ? 'Sending is open now.' : 'Sending is closed right now.'} Times below are in your own time zone.
        </p>
      )}
      {l && l.sentLast24h >= l.dailyLimit && (
        <Card className="flex items-start gap-3 border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <p>The daily limit of {l.dailyLimit} emails is reached, so emails below go out later than shown, as earlier sends pass the 24-hour mark.</p>
        </Card>
      )}
      {data.map((m) => (
        <ScheduledCard key={m.id} message={m} onDone={refresh} />
      ))}
    </div>
  );
}

function ScheduledCard({ message: m, onDone }: { message: OutreachMessage; onDone: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(m.subject ?? '');
  const [body, setBody] = useState(m.body);
  const [busy, setBusy] = useState<'' | 'save' | 'cancel'>('');
  const [error, setError] = useState('');
  const template = m.channel === 'WHATSAPP' && m.body.startsWith('[Template');

  // Start from the saved text: it may have changed since this card was first shown.
  function startEditing() {
    setSubject(m.subject ?? '');
    setBody(m.body);
    setEditing(true);
  }

  function stopEditing() {
    setSubject(m.subject ?? '');
    setBody(m.body);
    setError('');
    setEditing(false);
  }

  async function save() {
    setBusy('save');
    setError('');
    try {
      await api(`/outreach/messages/${m.id}`, { method: 'PATCH', json: m.channel === 'EMAIL' ? { subject, body } : { body } });
      await onDone();
      setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function cancelMessage() {
    const what = m.kind === 'reply' ? 'This reply will not be sent.' : 'It will not be sent, and the sequence stops for this lead.';
    if (!confirm(`Cancel this message to ${m.address}? ${what}`)) return;
    setBusy('cancel');
    setError('');
    try {
      await api(`/outreach/messages/${m.id}/reject`, { method: 'POST' });
      await onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy('');
    }
  }

  return (
    <Card className="p-5">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            {m.channel === 'EMAIL' ? <Mail size={16} className="text-slate-400" /> : <MessageCircle size={16} className="text-emerald-600" />}
            {m.lead ? (
              <Link href={`/leads/${m.lead.id}`} className="font-medium hover:text-brand-600">{m.lead.company.name}</Link>
            ) : (
              <span className="font-medium">Unknown lead</span>
            )}
            {m.kind === 'reply' && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700">Reply to lead</span>}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            To {m.contact?.name ? `${m.contact.name} · ` : ''}{m.address}
            {m.enrollment && ` · ${m.enrollment.sequence.name}`}
            {m.step && ` · step ${m.step.position + 1}`}
          </p>
        </div>
        <span className={clsx('flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium', m.expectedSendAt ? 'bg-sky-100 text-sky-700' : 'bg-amber-100 text-amber-800')}>
          <Clock size={14} /> {m.expectedSendAt ? `Sends ${sendTime(m.expectedSendAt)}` : `On hold: ${m.holdReason ?? 'waiting to send'}`}
        </span>
      </div>

      {m.error && <p className="mb-3 text-xs text-rose-600">Last try failed: {m.error}</p>}

      {editing ? (
        <>
          {m.channel === 'EMAIL' && (
            <Field label="Subject">
              <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
            </Field>
          )}
          <div className="mt-3">
            <Field label="Message" hint={m.channel === 'EMAIL' && m.kind !== 'reply' ? 'An unsubscribe link and your postal address are added at the bottom automatically.' : undefined}>
              <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={Math.min(16, Math.max(6, body.split('\n').length + 1))} />
            </Field>
          </div>
        </>
      ) : (
        <div className="rounded-lg bg-slate-50 px-4 py-3">
          {m.subject && <p className="text-sm font-medium">{m.subject}</p>}
          <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-sm text-slate-600">{m.body}</p>
        </div>
      )}

      <div className="mt-3"><ErrorText>{error}</ErrorText></div>
      <div className="mt-3 flex flex-wrap gap-2">
        {editing ? (
          <>
            <Button onClick={save} disabled={!!busy || !body.trim()}>
              <Check size={16} /> {busy === 'save' ? 'Saving…' : 'Save changes'}
            </Button>
            <Button variant="secondary" onClick={stopEditing} disabled={!!busy}>Discard changes</Button>
          </>
        ) : (
          <>
            {!template && (
              <Button variant="secondary" onClick={startEditing} disabled={!!busy}>
                <PenLine size={16} /> Edit
              </Button>
            )}
            <Button variant="ghost" onClick={cancelMessage} disabled={!!busy} className="text-rose-600 hover:bg-rose-50">
              <X size={16} /> {busy === 'cancel' ? 'Cancelling…' : 'Cancel message'}
            </Button>
          </>
        )}
      </div>
    </Card>
  );
}

/* ---------------- Replies ---------------- */

function Replies() {
  const router = useRouter();
  const { data } = useSWR<OutreachMessage[]>('/outreach/messages?direction=INBOUND', fetcher, { refreshInterval: 30_000 });
  const [drafting, setDrafting] = useState('');
  const [error, setError] = useState('');
  async function draft(id: string) {
    setDrafting(id);
    setError('');
    try {
      await api(`/outreach/messages/${id}/draft-reply`, { method: 'POST' });
      router.push('/outreach?tab=approvals');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDrafting('');
    }
  }
  if (!data) return <Spinner />;
  if (!data.length) {
    return (
      <Card>
        <EmptyState title="No replies yet" description="Replies are read from your inbox every 2 minutes, sorted by the AI, and the lead's sequence stops automatically." />
      </Card>
    );
  }
  return (
    <Card>
      <ul className="divide-y divide-slate-100">
        {data.map((m) => (
          <li key={m.id} className="px-5 py-4">
            <div className="flex flex-wrap items-center gap-2">
              {m.classification && <ReplyBadge value={m.classification} />}
              {m.lead ? (
                <Link href={`/leads/${m.lead.id}`} className="font-medium hover:text-brand-600">{m.lead.company.name}</Link>
              ) : (
                <span className="font-medium">{m.address}</span>
              )}
              <span className="text-sm text-slate-500">{m.contact?.name ?? m.address}</span>
              <span className="ml-auto text-xs text-slate-400">{timeAgo(m.sentAt ?? m.createdAt)}</span>
            </div>
            {m.subject && <p className="mt-1 text-sm font-medium text-slate-700">{m.subject}</p>}
            <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-sm text-slate-600">{m.body}</p>
            {m.classificationReason && <p className="mt-1 text-xs text-slate-400">AI: {m.classificationReason}</p>}
            {m.lead && m.classification && !['BOUNCE', 'UNSUBSCRIBE', 'OUT_OF_OFFICE'].includes(m.classification) && (
              <Button variant="secondary" className="mt-2 px-2.5 py-1 text-xs" onClick={() => draft(m.id)} disabled={!!drafting}>
                <PenLine size={14} /> {drafting === m.id ? 'Drafting…' : 'Draft reply with booking link'}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <div className="px-5 pb-3"><ErrorText>{error}</ErrorText></div>
    </Card>
  );
}

/* ---------------- Meetings ---------------- */

function Meetings() {
  const [scope, setScope] = useState<'upcoming' | 'past'>('upcoming');
  const { data, mutate } = useSWR<Meeting[]>(`/meetings?scope=${scope}`, fetcher, { refreshInterval: 60_000 });
  const [error, setError] = useState('');
  async function cancel(m: Meeting) {
    if (!confirm(`Cancel the meeting with ${m.attendeeName}? They will get a cancellation email.`)) return;
    setError('');
    try {
      await api(`/meetings/${m.id}/cancel`, { method: 'POST' });
      await mutate();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <Card>
      <div className="flex items-center gap-2 border-b border-slate-100 px-5 py-3">
        {(['upcoming', 'past'] as const).map((s) => (
          <button key={s} onClick={() => setScope(s)} className={clsx('rounded-md px-3 py-1 text-sm capitalize', scope === s ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100')}>{s}</button>
        ))}
        <span className="ml-auto text-xs text-slate-400">Leads book from the link in your replies</span>
      </div>
      {!data ? (
        <div className="p-5"><Spinner /></div>
      ) : data.length === 0 ? (
        <EmptyState title={scope === 'upcoming' ? 'No upcoming meetings' : 'No past meetings'} description="When an interested lead picks a time on your booking page, the meeting appears here and the lead moves to “Meeting booked”." />
      ) : (
        <ul className="divide-y divide-slate-100">
          {data.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
              <CalendarCheck size={18} className={m.status === 'BOOKED' ? 'text-emerald-600' : 'text-slate-300'} />
              <div className="min-w-0 flex-1">
                <p className={clsx('font-medium', m.status === 'CANCELLED' && 'text-slate-400 line-through')}>{when(m.startsAt)}</p>
                <p className="text-sm text-slate-500">
                  <Link href={`/leads/${m.lead.id}`} className="text-brand-600">{m.lead.company.name}</Link> · {m.attendeeName} · {m.attendeeEmail}
                </p>
                {m.notes && <p className="mt-0.5 text-xs text-slate-500">“{m.notes}”</p>}
              </div>
              {m.status === 'BOOKED' && scope === 'upcoming' && (
                <Button variant="ghost" className="text-rose-600 hover:bg-rose-50" onClick={() => cancel(m)}>Cancel</Button>
              )}
              {m.status === 'CANCELLED' && <span className="text-xs text-slate-400">cancelled</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="px-5 pb-3"><ErrorText>{error}</ErrorText></div>
    </Card>
  );
}

/* ---------------- Sent ---------------- */

function Sent() {
  const { data } = useSWR<OutreachMessage[]>('/outreach/messages?direction=OUTBOUND&take=200', fetcher, { refreshInterval: 30_000 });
  if (!data) return <Spinner />;
  // Messages still waiting have their own tabs: Approvals and Scheduled.
  const rows = data.filter((m) => m.status !== 'PENDING_APPROVAL' && m.status !== 'QUEUED');
  if (!rows.length) return <Card><EmptyState title="Nothing sent yet" description="Messages appear here once they are sent. Those still waiting are under Scheduled." /></Card>;
  return (
    <Card className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-5 py-3 font-medium">Lead</th>
            <th className="px-3 py-3 font-medium">Message</th>
            <th className="px-3 py-3 font-medium">Status</th>
            <th className="px-3 py-3 font-medium">Opened</th>
            <th className="px-3 py-3 font-medium">Reply</th>
            <th className="px-5 py-3 font-medium">When</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((m) => (
            <tr key={m.id} className="align-top">
              <td className="px-5 py-3">
                {m.lead ? <Link href={`/leads/${m.lead.id}`} className="font-medium hover:text-brand-600">{m.lead.company.name}</Link> : '—'}
                <p className="text-xs text-slate-500">{m.address}</p>
              </td>
              <td className="max-w-xs px-3 py-3">
                <p className="truncate">{m.channel === 'WHATSAPP' ? 'WhatsApp' : m.subject}</p>
                <p className="text-xs text-slate-500">
                  {m.enrollment?.sequence.name ?? 'Sequence'} · step {(m.step?.position ?? 0) + 1}{m.variant ? ` · ${m.variant.label}` : ''}
                </p>
                {m.error && <p className="text-xs text-rose-600">{m.error}</p>}
              </td>
              <td className="px-3 py-3"><MessageStatusBadge status={m.status} /></td>
              <td className="px-3 py-3 text-slate-600">{m.openedAt ? `${m.openCount}×` : '—'}</td>
              <td className="px-3 py-3">{m.replyClass ? <ReplyBadge value={m.replyClass} /> : '—'}</td>
              <td className="whitespace-nowrap px-5 py-3 text-slate-500">
                {timeAgo(m.sentAt ?? m.createdAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

/* ---------------- Sequences ---------------- */

function Sequences() {
  const { data } = useSWR<SequenceListItem[]>('/outreach/sequences', fetcher);
  if (!data) return <Spinner />;
  if (!data.length) {
    return (
      <Card>
        <EmptyState
          title="No sequences yet"
          description="A sequence is a first message plus automatic follow-ups (for example day 0, day 3, day 7). Leads stop receiving them as soon as they reply."
          action={<Link href="/outreach/sequences/new"><Button><Plus size={16} /> Create your first sequence</Button></Link>}
        />
      </Card>
    );
  }
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {data.map((s) => {
        const active = (s.enrollments.ACTIVE ?? 0) + (s.enrollments.PAUSED ?? 0);
        const total = Object.values(s.enrollments).reduce((a, b) => a + (b ?? 0), 0);
        return (
          <Link key={s.id} href={`/outreach/sequences/${s.id}`}>
            <Card className="h-full p-5 transition hover:border-brand-200 hover:shadow">
              <div className="flex items-start justify-between gap-2">
                <p className="font-medium">{s.name}</p>
                <SequenceBadge status={s.status} />
              </div>
              {s.description && <p className="mt-1 line-clamp-2 text-sm text-slate-500">{s.description}</p>}
              <dl className="mt-4 grid grid-cols-4 gap-2 text-center">
                <Stat label="Leads" value={`${active}/${total}`} hint="in progress / total" />
                <Stat label="Sent" value={s.sent} />
                <Stat label="Replied" value={pct(s.replied, s.sent)} />
                <Stat label="Interested" value={s.interested} />
              </dl>
              <p className="mt-3 text-xs text-slate-400">{s._count.steps} step{s._count.steps === 1 ? '' : 's'} · created {timeAgo(s.createdAt)}{s.createdBy ? ` by ${s.createdBy.name}` : ''}</p>
            </Card>
          </Link>
        );
      })}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-2 py-2" title={hint}>
      <dd className="text-base font-semibold tabular-nums">{value}</dd>
      <dt className="text-[11px] text-slate-500">{label}</dt>
    </div>
  );
}

/* ---------------- Setup ---------------- */

function Setup({ status, onChange }: { status?: OutreachStatus; onChange: () => void }) {
  const [to, setTo] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  if (!status) return <Spinner />;

  async function testEmail(e: FormEvent) {
    e.preventDefault();
    setBusy('test');
    setMsg('');
    setError('');
    try {
      await api('/outreach/test-email', { method: 'POST', json: { to } });
      setMsg(`Test email sent to ${to}. Check that inbox (and spam).`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }
  async function syncNow() {
    setBusy('sync');
    setMsg('');
    setError('');
    try {
      const r = await api<{ fetched?: number; matched?: number; skipped?: string }>('/outreach/sync', { method: 'POST' });
      setMsg(r.skipped ? r.skipped : `Inbox checked: ${r.fetched} new message(s), ${r.matched} matched to outreach.`);
      onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  const l = status.limits;
  const days =
    l.sendDays.length === 7 ? 'every day' : l.sendDays.join() === '1,2,3,4,5' ? 'Mon–Fri' : l.sendDays.map((d) => DAY_NAMES[d]).join(', ');
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        {status.warnings.length > 0 && (
          <Card className="border-amber-200 bg-amber-50 p-5">
            <h2 className="mb-2 flex items-center gap-2 font-medium text-amber-900"><AlertTriangle size={18} /> Needs attention</h2>
            <ul className="list-disc space-y-1 pl-5 text-sm text-amber-900">{status.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          </Card>
        )}
        <Card className="divide-y divide-slate-100">
          <SetupRow icon={<Mail size={18} />} title="Email sending (SMTP)" ok={status.email.configured} detail={status.email.configured ? `${status.email.from} via ${status.email.host}` : 'Not configured'} />
          <SetupRow icon={<Inbox size={18} />} title="Reply detection (IMAP)" ok={status.inbox.configured} detail={status.inbox.configured ? `${status.inbox.host}${status.inbox.lastSyncAt ? ` · last checked ${timeAgo(status.inbox.lastSyncAt)}` : ' · not checked yet'}` : 'Not configured'} />
          <SetupRow icon={<MessageCircle size={18} />} title="WhatsApp (Meta Cloud API)" ok={status.whatsapp.configured} detail={status.whatsapp.configured ? `Webhook: ${status.whatsapp.webhookUrl}` : 'Optional · not configured'} />
          <SetupRow icon={<Sparkles size={18} />} title="AI writer & reply sorting (Claude)" ok={status.ai} detail={status.ai ? 'On' : 'Off: using templates and simple rules'} />
        </Card>
        <Card className="p-5">
          <h2 className="mb-3 font-medium">Settings in apps/api/.env</h2>
          <pre className="overflow-x-auto rounded-lg bg-slate-900 p-4 text-xs leading-relaxed text-slate-100">{`# Sending mailbox (Google Workspace: smtp.gmail.com, port 587, use an App Password)
OUTREACH_FROM_NAME=Your Name from Bizaffix
OUTREACH_FROM_EMAIL=you@yourdomain.com
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=you@yourdomain.com
SMTP_PASS=your-app-password
# Reply detection (same mailbox)
IMAP_HOST=imap.gmail.com
# Safety limits
OUTREACH_DAILY_LIMIT=40
OUTREACH_SEND_HOURS=9-17
OUTREACH_SEND_DAYS=1-5
OUTREACH_TIMEZONE=Asia/Karachi
OUTREACH_PHYSICAL_ADDRESS=Bizaffix, Street, City, Country
PUBLIC_API_URL=https://api.yourdomain.com/api`}</pre>
          <p className="mt-2 text-xs text-slate-500">Restart the app after editing .env. The full list, including WhatsApp, is in .env.example.</p>
        </Card>
      </div>
      <div className="space-y-6">
        <Card className="p-5">
          <h2 className="mb-3 font-medium">Sending limits</h2>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between"><dt className="text-slate-500">Sent in last 24h</dt><dd className="tabular-nums">{l.sentLast24h} / {l.dailyLimit}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Max per minute</dt><dd>{l.perMinute}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Sending hours</dt><dd>{l.sendHours[0]}:00–{l.sendHours[1]}:00, {days}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Timezone</dt><dd>{l.timezone}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Right now</dt><dd className={l.inWindowNow ? 'text-emerald-600' : 'text-slate-500'}>{l.inWindowNow ? 'Sending' : 'Outside sending hours'}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Open tracking</dt><dd>{status.trackOpens ? 'On' : 'Off'}</dd></div>
          </dl>
        </Card>
        <Card className="space-y-4 p-5">
          <form onSubmit={testEmail} className="space-y-2">
            <Field label="Send a test email">
              <Input type="email" required value={to} onChange={(e) => setTo(e.target.value)} placeholder="you@example.com" />
            </Field>
            <Button type="submit" variant="secondary" disabled={!status.email.configured || busy === 'test'} className="w-full">
              <Mail size={16} /> {busy === 'test' ? 'Sending…' : 'Send test'}
            </Button>
          </form>
          <Button variant="secondary" onClick={syncNow} disabled={!status.inbox.configured || busy === 'sync'} className="w-full">
            <RefreshCw size={16} className={busy === 'sync' ? 'animate-spin' : ''} /> Check inbox now
          </Button>
          {msg && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{msg}</p>}
          <ErrorText>{error}</ErrorText>
        </Card>
      </div>
    </div>
  );
}

function SetupRow({ icon, title, ok, detail }: { icon: ReactNode; title: string; ok: boolean; detail: string }) {
  return (
    <div className="flex items-center gap-3 px-5 py-4">
      <div className={clsx('rounded-lg p-2', ok ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-400')}>{icon}</div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="truncate text-xs text-slate-500">{detail}</p>
      </div>
      <span className={clsx('text-xs font-medium', ok ? 'text-emerald-600' : 'text-slate-400')}>{ok ? 'Connected' : 'Off'}</span>
    </div>
  );
}
