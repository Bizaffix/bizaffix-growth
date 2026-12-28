'use client';

import Link from 'next/link';
import { useState } from 'react';
import useSWR from 'swr';
import { Mail, MessageCircle, Send } from 'lucide-react';
import { api, fetcher } from '@/lib/api';
import { sendTime, timeAgo } from '@/lib/format';
import type { Contact, Enrollment, OutreachMessage, SequenceListItem } from '@/lib/types';
import { Button, Card, ErrorText, Select } from '@/components/ui';
import { EnrollmentBadge, MessageStatusBadge, ReplyBadge } from '../../outreach/outreach-ui';

/** Outreach for one lead: add to a sequence, see its progress and the full conversation. */
export function OutreachCard({ leadId, contacts, onChange }: { leadId: string; contacts: Contact[]; onChange: () => void }) {
  const { data: sequences } = useSWR<SequenceListItem[]>('/outreach/sequences', fetcher);
  const { data: enrollments, mutate: refreshEnrollments } = useSWR<Enrollment[]>(`/outreach/enrollments?leadId=${leadId}`, fetcher);
  const { data: messages, mutate: refreshMessages } = useSWR<OutreachMessage[]>(`/outreach/messages?leadId=${leadId}`, fetcher, { refreshInterval: 20_000 });
  const [sequenceId, setSequenceId] = useState('');
  const [contactId, setContactId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const usable = sequences?.filter((s) => s.status === 'ACTIVE' || s.status === 'DRAFT' || s.status === 'PAUSED') ?? [];
  const reachable = contacts.filter((c) => !c.doNotContact && (c.email || (c.whatsappOptIn && c.phone)));

  async function enroll() {
    if (!sequenceId) return;
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const r = await api<{ enrolled: unknown[]; skipped: { reason: string }[]; note?: string }>(`/outreach/sequences/${sequenceId}/enroll`, {
        method: 'POST',
        json: { leadIds: [leadId], ...(contactId ? { contactId } : {}) },
      });
      if (r.enrolled.length) setInfo(r.note ?? 'Added. The first message will appear in Outreach → Approvals within a minute.');
      else setError(r.skipped[0]?.reason ?? 'Could not add this lead');
      await Promise.all([refreshEnrollments(), refreshMessages()]);
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
        <h2 className="flex items-center gap-2 font-medium"><Send size={18} className="text-brand-600" /> Outreach</h2>
        <Link href="/outreach" className="text-xs text-brand-600">Open Outreach</Link>
      </div>

      <div className="space-y-3 border-b border-slate-100 p-5">
        {usable.length === 0 ? (
          <p className="text-sm text-slate-500">
            No sequences yet. <Link href="/outreach/sequences/new" className="text-brand-600">Create one</Link> to start emailing this lead.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Select value={sequenceId} onChange={(e) => setSequenceId(e.target.value)} className="min-w-0 flex-1">
              <option value="">Choose a sequence…</option>
              {usable.map((s) => <option key={s.id} value={s.id}>{s.name}{s.status !== 'ACTIVE' ? ` (${s.status.toLowerCase()})` : ''}</option>)}
            </Select>
            {reachable.length > 1 && (
              <Select value={contactId} onChange={(e) => setContactId(e.target.value)} className="min-w-0 flex-1">
                <option value="">Best contact</option>
                {reachable.map((c) => <option key={c.id} value={c.id}>{c.name}{c.email ? ` · ${c.email}` : ''}</option>)}
              </Select>
            )}
            <Button onClick={enroll} disabled={!sequenceId || busy}>{busy ? 'Adding…' : 'Add to sequence'}</Button>
          </div>
        )}
        {reachable.length === 0 && usable.length > 0 && (
          <p className="text-xs text-slate-500">No contact with an email yet. If Research found a public business email, it will be used automatically.</p>
        )}
        <ErrorText>{error}</ErrorText>
        {info && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{info}</p>}
      </div>

      {enrollments && enrollments.length > 0 && (
        <ul className="divide-y divide-slate-100 border-b border-slate-100">
          {enrollments.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-2 px-5 py-3 text-sm">
              <Link href={`/outreach/sequences/${e.sequence.id}`} className="font-medium hover:text-brand-600">{e.sequence.name}</Link>
              <EnrollmentBadge status={e.status} />
              <span className="text-xs text-slate-500">
                {Math.min(e.currentStep, e.sequence._count.steps)}/{e.sequence._count.steps} sent · {e.contact.email ?? e.contact.phone}
              </span>
              {e.stoppedReason && e.status !== 'ACTIVE' && <span className="w-full text-xs text-slate-400">{e.stoppedReason}</span>}
            </li>
          ))}
        </ul>
      )}

      {messages && messages.length > 0 ? (
        <ul className="divide-y divide-slate-100">
          {messages.map((m) => (
            <li key={m.id} className={`px-5 py-3 ${m.direction === 'INBOUND' ? 'bg-violet-50/40' : ''}`}>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {m.channel === 'EMAIL' ? <Mail size={14} className="text-slate-400" /> : <MessageCircle size={14} className="text-emerald-600" />}
                <span className="font-medium text-slate-700">{m.direction === 'INBOUND' ? `From ${m.address}` : `To ${m.address}`}</span>
                {m.direction === 'INBOUND' && m.classification ? <ReplyBadge value={m.classification} /> : <MessageStatusBadge status={m.status} />}
                {m.openedAt && m.direction === 'OUTBOUND' && <span className="text-slate-400">opened</span>}
                <span className="ml-auto text-slate-400">{timeAgo(m.sentAt ?? m.createdAt)}</span>
              </div>
              {m.subject && <p className="mt-1 text-sm font-medium">{m.subject}</p>}
              <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap text-sm text-slate-600">{m.body}</p>
              {m.status === 'PENDING_APPROVAL' && <Link href="/outreach" className="text-xs font-medium text-amber-700">Review in Approvals →</Link>}
              {m.status === 'QUEUED' && m.direction === 'OUTBOUND' && (
                <p className="mt-1 text-xs text-slate-500">
                  {m.expectedSendAt ? `Sends ${sendTime(m.expectedSendAt)}.` : `On hold: ${m.holdReason ?? 'waiting to send'}.`}{' '}
                  <Link href="/outreach?tab=scheduled" className="font-medium text-brand-600">Edit in Scheduled →</Link>
                </p>
              )}
              {m.error && m.status !== 'SENT' && <p className="text-xs text-rose-600">{m.error}</p>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-5 py-4 text-sm text-slate-500">No messages yet.</p>
      )}
    </Card>
  );
}

/** One contact with outreach switches: WhatsApp opt-in and do-not-contact. */
export function ContactRow({ contact: c, onChange }: { contact: Contact; onChange: () => void }) {
  const [error, setError] = useState('');
  async function patch(json: Partial<Pick<Contact, 'whatsappOptIn' | 'doNotContact'>>) {
    setError('');
    try {
      await api(`/outreach/contacts/${c.id}`, { method: 'PATCH', json });
      onChange();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <li>
      <p className="font-medium">
        {c.name}
        {c.doNotContact && <span className="ml-2 rounded bg-rose-50 px-1.5 text-[11px] font-medium text-rose-700">do not contact</span>}
      </p>
      <p className="text-slate-500">{[c.title, c.email, c.phone].filter(Boolean).join(' · ')}</p>
      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
        <label className="flex items-center gap-1.5" title="Only tick this if the person agreed to receive WhatsApp messages from you">
          <input type="checkbox" checked={c.whatsappOptIn} onChange={(e) => patch({ whatsappOptIn: e.target.checked })} className="accent-emerald-600" />
          Opted in to WhatsApp
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={c.doNotContact} onChange={(e) => patch({ doNotContact: e.target.checked })} className="accent-rose-600" />
          Do not contact
        </label>
      </div>
      {error && <p className="text-xs text-rose-600">{error}</p>}
    </li>
  );
}
