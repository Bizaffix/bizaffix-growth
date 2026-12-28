'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import useSWR from 'swr';
import { ArrowLeft, Bot, ExternalLink, Gauge, Sparkles, User } from 'lucide-react';
import { BIZAFFIX_SERVICES, LEAD_PRIORITIES, LEAD_STAGES, LEAD_STAGE_LABELS, leadSourceLabel, type BizaffixServiceKey } from '@bizaffix/shared';
import { api, fetcher } from '@/lib/api';
import { money, scoreBg, scoreColor, timeAgo } from '@/lib/format';
import type { LeadDetail } from '@/lib/types';
import { Button, Card, ErrorText, Field, Input, Select, Spinner, StageBadge, Textarea } from '@/components/ui';
import { ContactRow, OutreachCard } from './outreach-card';

export default function LeadDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [waitingForAgents, setWaitingForAgents] = useState(false);
  const { data: lead, error, mutate } = useSWR<LeadDetail>(`/leads/${id}`, fetcher, {
    // Poll briefly while agents work (right after creation or when a re-run was requested).
    refreshInterval: (d) => (waitingForAgents || (d && !d.qualifiedAt && Date.now() - new Date(d.createdAt).getTime() < 120_000) ? 3000 : 0),
  });
  const [note, setNote] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);

  if (error) return <p className="text-rose-600">{error.message}</p>;
  if (!lead) return <Spinner />;

  async function update(patch: Record<string, unknown>) {
    setActionError('');
    try {
      await api(`/leads/${id}`, { method: 'PATCH', json: patch });
      await mutate();
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  async function addNote(e: FormEvent) {
    e.preventDefault();
    if (!note.trim()) return;
    await api(`/leads/${id}/notes`, { method: 'POST', json: { content: note } });
    setNote('');
    await mutate();
  }

  async function runAudit() {
    if (!lead?.company.website) return;
    setBusy(true);
    setActionError('');
    try {
      const audit = await api<{ id: string }>('/audits', { method: 'POST', json: { url: lead.company.website, leadId: id } });
      router.push(`/audits/${audit.id}`);
    } catch (e) {
      setActionError((e as Error).message);
      setBusy(false);
    }
  }

  async function runAgents() {
    setActionError('');
    try {
      await api(`/leads/${id}/${lead?.company.website ? 'research' : 'qualify'}`, { method: 'POST' });
      setWaitingForAgents(true);
      setTimeout(() => setWaitingForAgents(false), 60_000);
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  const c = lead.company;
  const r = c.researchData;
  return (
    <>
      <Link href="/leads" className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft size={16} /> Back to leads
      </Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold">{c.name}</h1>
            <StageBadge stage={lead.stage} />
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {[c.industry, [c.city, c.country].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || 'No details yet'}
          </p>
          {c.website && (
            <a href={c.website} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-sm text-brand-600">
              {c.domain} <ExternalLink size={14} />
            </a>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={runAgents} disabled={waitingForAgents}>
            <Sparkles size={16} /> {waitingForAgents ? 'Agents working…' : c.website ? 'Research & qualify' : 'Re-qualify'}
          </Button>
          <Button onClick={runAudit} disabled={!c.website || busy} title={c.website ? '' : 'Add a website to audit'}>
            <Gauge size={16} /> {busy ? 'Starting…' : 'Run website audit'}
          </Button>
        </div>
      </div>
      <ErrorText>{actionError}</ErrorText>

      <div className="mt-4 grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {r && (
            <Card className="p-5">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="flex items-center gap-2 font-medium"><Bot size={18} className="text-brand-600" /> Company research</h2>
                <span className="text-xs text-slate-400">{r.generatedBy === 'llm' ? 'AI profile' : 'Basic profile'} · {c.researchedAt && timeAgo(c.researchedAt)}</span>
              </div>
              <p className="text-sm leading-relaxed text-slate-700">{r.summary}</p>
              <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                {r.servicesOffered.length > 0 && <div><dt className="text-xs text-slate-500">They offer</dt><dd>{r.servicesOffered.join(', ')}</dd></div>}
                {r.targetCustomers !== 'Unknown' && <div><dt className="text-xs text-slate-500">Their customers</dt><dd>{r.targetCustomers}</dd></div>}
                {r.estimatedSize !== 'Unknown' && <div><dt className="text-xs text-slate-500">Estimated size</dt><dd>{r.estimatedSize}</dd></div>}
                {r.technologies.length > 0 && <div><dt className="text-xs text-slate-500">Website tech</dt><dd>{r.technologies.join(', ')}</dd></div>}
                {r.emails.length > 0 && <div><dt className="text-xs text-slate-500">Public business emails</dt><dd>{r.emails.join(', ')}</dd></div>}
                {Object.keys(r.socialLinks).length > 0 && (
                  <div><dt className="text-xs text-slate-500">Social</dt><dd className="flex flex-wrap gap-2">{Object.entries(r.socialLinks).map(([k, v]) => <a key={k} href={v} target="_blank" rel="noreferrer" className="capitalize text-brand-600">{k}</a>)}</dd></div>
                )}
              </dl>
              {r.likelyNeeds.length > 0 && (
                <>
                  <h3 className="mt-5 text-sm font-medium">Likely needs</h3>
                  <ul className="mt-2 space-y-1.5 text-sm">
                    {r.likelyNeeds.map((n, i) => (
                      <li key={i}><span className="font-medium">{BIZAFFIX_SERVICES[n.service as BizaffixServiceKey] ?? n.service}:</span> <span className="text-slate-600">{n.reason}</span></li>
                    ))}
                  </ul>
                </>
              )}
              {r.talkingPoints.length > 0 && (
                <>
                  <h3 className="mt-5 text-sm font-medium">Talking points</h3>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700">{r.talkingPoints.map((t, i) => <li key={i}>{t}</li>)}</ul>
                </>
              )}
            </Card>
          )}
          <OutreachCard leadId={lead.id} contacts={c.contacts} onChange={() => mutate()} />

          <Card className="p-5">
            <h2 className="mb-4 font-medium">Deal</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Stage">
                <Select value={lead.stage} onChange={(e) => update({ stage: e.target.value })}>
                  {LEAD_STAGES.map((s) => <option key={s} value={s}>{LEAD_STAGE_LABELS[s]}</option>)}
                </Select>
              </Field>
              <Field label="Priority">
                <Select value={lead.priority} onChange={(e) => update({ priority: e.target.value })}>
                  {LEAD_PRIORITIES.map((p) => <option key={p} value={p}>{p.toLowerCase()}</option>)}
                </Select>
              </Field>
              <Field label={`Deal value (${lead.currency})`}>
                <Input
                  type="number"
                  min={0}
                  defaultValue={lead.dealValue ?? ''}
                  onBlur={(e) => update({ dealValue: e.target.value === '' ? null : Number(e.target.value) })}
                />
              </Field>
              <Field label="Qualification score (0–100)">
                <Input
                  type="number"
                  min={0}
                  max={100}
                  defaultValue={lead.score ?? ''}
                  onBlur={(e) => update({ score: e.target.value === '' ? null : Number(e.target.value) })}
                />
              </Field>
            </div>
          </Card>

          <Card>
            <div className="border-b border-slate-100 px-5 py-4">
              <h2 className="font-medium">Timeline</h2>
            </div>
            <form onSubmit={addNote} className="flex gap-2 border-b border-slate-100 p-4">
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Add a note…" />
              <Button type="submit" className="self-end">Add</Button>
            </form>
            <ul className="divide-y divide-slate-100">
              {lead.activities.map((a) => (
                <li key={a.id} className="flex gap-3 px-5 py-3">
                  <div className={`mt-0.5 h-fit rounded-full p-1.5 ${a.actorType === 'AGENT' ? 'bg-brand-50 text-brand-600' : 'bg-slate-100 text-slate-500'}`}>
                    {a.actorType === 'AGENT' ? <Bot size={14} /> : <User size={14} />}
                  </div>
                  <div>
                    <p className="whitespace-pre-wrap text-sm">{a.content}</p>
                    <p className="text-xs text-slate-400">{a.type.toLowerCase().replace('_', ' ')} · {timeAgo(a.createdAt)}</p>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        </div>

        <div className="space-y-6">
          <Card className="p-5">
            <div className="flex items-center justify-between">
              <h2 className="font-medium">Qualification</h2>
              {lead.qualifiedAt && <span className="text-xs text-slate-400">{timeAgo(lead.qualifiedAt)}</span>}
            </div>
            {lead.score == null ? (
              <p className="mt-2 text-sm text-slate-500">{lead.qualifiedAt ? 'Not scored.' : 'The qualification agent will score this lead shortly.'}</p>
            ) : (
              <>
                <div className="mt-3 flex items-baseline gap-2">
                  <span className={`text-3xl font-semibold tabular-nums ${scoreColor(lead.score)}`}>{lead.score}</span>
                  <span className="text-sm text-slate-500">/ 100 · {lead.priority.toLowerCase()} priority</span>
                </div>
                <div className="mt-2 h-1.5 rounded-full bg-slate-100"><div className={`h-1.5 rounded-full ${scoreBg(lead.score)}`} style={{ width: `${lead.score}%` }} /></div>
                {lead.qualification && (
                  <ul className="mt-4 space-y-1 text-xs text-slate-600">
                    {lead.qualification.reasons.map((reason, i) => <li key={i}>{reason}</li>)}
                  </ul>
                )}
              </>
            )}
          </Card>
          <Card className="p-5">
            <h2 className="mb-3 font-medium">Summary</h2>
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between"><dt className="text-slate-500">Value</dt><dd>{money(lead.dealValue, lead.currency)}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Owner</dt><dd>{lead.owner?.name ?? '—'}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Interested in</dt><dd>{lead.interestedService ?? '—'}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Phone</dt><dd>{c.phone ?? '—'}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Source</dt><dd>{leadSourceLabel(lead.lastInboundSource ?? c.source)}</dd></div>
              {lead.lastInboundAt && <div className="flex justify-between"><dt className="text-slate-500">Last enquiry</dt><dd>{timeAgo(lead.lastInboundAt)}</dd></div>}
              {c.placeRating != null && <div className="flex justify-between"><dt className="text-slate-500">Google rating</dt><dd>{c.placeRating}★ ({c.placeReviewCount})</dd></div>}
              <div className="flex justify-between"><dt className="text-slate-500">Created</dt><dd>{new Date(lead.createdAt).toLocaleDateString()}</dd></div>
            </dl>
            {lead.notes && <p className="mt-4 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm text-slate-600">{lead.notes}</p>}
          </Card>

          <Card className="p-5">
            <h2 className="mb-3 font-medium">Contacts</h2>
            {c.contacts.length === 0 ? (
              <p className="text-sm text-slate-500">No contacts yet.</p>
            ) : (
              <ul className="space-y-3 text-sm">
                {c.contacts.map((ct) => (
                  <ContactRow key={ct.id} contact={ct} onChange={() => mutate()} />
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-5">
            <h2 className="mb-3 font-medium">Website audits</h2>
            {c.audits.length === 0 ? (
              <p className="text-sm text-slate-500">No audits yet.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {c.audits.map((a) => (
                  <li key={a.id}>
                    <Link href={`/audits/${a.id}`} className="flex justify-between hover:text-brand-600">
                      <span>{new Date(a.createdAt).toLocaleDateString()}</span>
                      <span className={`font-semibold ${scoreColor(a.overallScore)}`}>{a.overallScore ?? a.status.toLowerCase()}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
