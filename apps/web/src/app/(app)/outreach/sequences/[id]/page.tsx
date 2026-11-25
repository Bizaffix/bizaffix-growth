'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { ArrowLeft, Pause, Play, Plus, Save, Trash2, UserPlus } from 'lucide-react';
import { LEAD_STAGES, LEAD_STAGE_LABELS, OUTREACH_PLACEHOLDERS, type LeadStage } from '@bizaffix/shared';
import { api, ApiError, fetcher } from '@/lib/api';
import { timeUntil } from '@/lib/format';
import type { Enrollment, Sequence, SequenceStep, SequenceVariant, VariantStats } from '@/lib/types';
import { Button, Card, ErrorText, Field, Input, Select, Spinner, StageBadge, Textarea } from '@/components/ui';
import { EnrollmentBadge, pct, SequenceBadge } from '../../outreach-ui';

const LABELS = ['A', 'B', 'C', 'D', 'E'];

const blankVariant = (label: string, aiInstructions = ''): SequenceVariant => ({
  label,
  subject: null,
  body: null,
  aiInstructions: aiInstructions || null,
  waTemplateName: null,
  waLanguage: null,
  waParams: null,
  weight: 1,
});

/** A sensible starting point: first touch with an A/B test, then two follow-ups. */
const STARTER: SequenceStep[] = [
  {
    channel: 'EMAIL',
    delayDays: 0,
    variants: [
      blankVariant('A', 'Open with the single most valuable finding from their website audit and offer to send the full report for free.'),
      blankVariant('B', 'Lead with one specific growth idea for their industry (e.g. online booking, faster mobile site, AI chat) and ask for a 15-minute call.'),
    ],
  },
  { channel: 'EMAIL', delayDays: 3, variants: [blankVariant('A', 'Short, friendly bump. Add one new helpful detail from their website. 2-3 sentences.')] },
  { channel: 'EMAIL', delayDays: 5, variants: [blankVariant('A', 'Polite last note: say you will stop here, leave the door open, no pressure.')] },
];

interface Draft {
  name: string;
  description: string;
  stopOnReply: boolean;
  steps: SequenceStep[];
}

export default function SequencePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const isNew = id === 'new';
  const { data, mutate } = useSWR<Sequence>(isNew ? null : `/outreach/sequences/${id}`, fetcher);
  const [draft, setDraft] = useState<Draft | null>(isNew ? { name: '', description: '', stopOnReply: true, steps: STARTER } : null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  useEffect(() => {
    if (data && !draft) setDraft({ name: data.name, description: data.description ?? '', stopOnReply: data.stopOnReply, steps: data.steps });
  }, [data, draft]);

  if (!draft) return <Spinner />;

  const setStep = (i: number, patch: Partial<SequenceStep>) => setDraft({ ...draft, steps: draft.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const setVariant = (i: number, k: number, patch: Partial<SequenceVariant>) =>
    setStep(i, { variants: draft.steps[i].variants.map((v, j) => (j === k ? { ...v, ...patch } : v)) });

  async function save() {
    if (!draft) return;
    setSaving(true);
    setError('');
    setSaved('');
    const payload = {
      name: draft.name,
      description: draft.description || null,
      stopOnReply: draft.stopOnReply,
      steps: draft.steps.map((s) => ({
        id: s.id,
        channel: s.channel,
        delayDays: s.delayDays,
        variants: s.variants.map((v) => ({ ...v, waParams: v.waParams?.length ? v.waParams : null })),
      })),
    };
    try {
      if (isNew) {
        const s = await api<Sequence>('/outreach/sequences', { method: 'POST', json: payload });
        router.replace(`/outreach/sequences/${s.id}`);
      } else {
        const s = await api<Sequence>(`/outreach/sequences/${id}`, { method: 'PUT', json: payload });
        await mutate(s, { revalidate: false });
        setDraft({ name: s.name, description: s.description ?? '', stopOnReply: s.stopOnReply, steps: s.steps });
        setSaved('Saved');
      }
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { issues?: { path: string; message: string }[] }) : null;
      setError(body?.issues?.map((i) => `${i.path}: ${i.message}`).join(', ') || (e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function setStatus(status: string) {
    setError('');
    try {
      await api(`/outreach/sequences/${id}/status`, { method: 'PATCH', json: { status } });
      await mutate();
      if (status === 'ARCHIVED') router.push('/outreach?tab=sequences');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const stats = data?.stats.variants ?? {};
  return (
    <>
      <Link href="/outreach?tab=sequences" className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft size={16} /> All sequences
      </Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold">{isNew ? 'New sequence' : data?.name}</h1>
            {data && <SequenceBadge status={data.status} />}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {isNew ? 'Set up the messages, save, then activate and add leads.' : 'Edits apply to the next messages written; sent messages are not changed.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {data && data.status !== 'ACTIVE' && <Button variant="secondary" onClick={() => setStatus('ACTIVE')}><Play size={16} /> Activate</Button>}
          {data?.status === 'ACTIVE' && <Button variant="secondary" onClick={() => setStatus('PAUSED')}><Pause size={16} /> Pause</Button>}
          <Button onClick={save} disabled={saving}><Save size={16} /> {saving ? 'Saving…' : isNew ? 'Create sequence' : 'Save changes'}</Button>
        </div>
      </div>
      <ErrorText>{error}</ErrorText>
      {saved && <p className="text-sm text-emerald-600">{saved}</p>}

      <div className="mt-4 grid gap-6 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Card className="grid gap-4 p-5 sm:grid-cols-2">
            <Field label="Name">
              <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Clinics UK: website audit" />
            </Field>
            <Field label="Description (optional)">
              <Input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="Who this is for" />
            </Field>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input type="checkbox" checked={draft.stopOnReply} onChange={(e) => setDraft({ ...draft, stopOnReply: e.target.checked })} className="h-4 w-4 accent-brand-600" />
              Stop follow-ups as soon as the lead replies (recommended)
            </label>
          </Card>

          {draft.steps.map((step, i) => (
            <Card key={step.id ?? `new-${i}`} className="p-5">
              <div className="mb-4 flex flex-wrap items-center gap-3">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-50 text-sm font-semibold text-brand-700">{i + 1}</span>
                <p className="font-medium">{i === 0 ? 'First message' : `Follow-up ${i}`}</p>
                <span className="text-xs text-slate-500">{i === 0 ? 'Needs your approval before it sends' : 'Sends automatically if there is no reply'}</span>
                <div className="ml-auto flex items-center gap-2">
                  <Select value={step.channel} onChange={(e) => setStep(i, { channel: e.target.value as SequenceStep['channel'] })} className="w-auto py-1.5">
                    <option value="EMAIL">Email</option>
                    <option value="WHATSAPP">WhatsApp</option>
                  </Select>
                  {i > 0 && (
                    <label className="flex items-center gap-1.5 text-sm text-slate-600">
                      wait
                      <Input type="number" min={0} max={90} value={step.delayDays} onChange={(e) => setStep(i, { delayDays: Number(e.target.value) })} className="w-16 py-1.5" />
                      days
                    </label>
                  )}
                  {draft.steps.length > 1 && (
                    <button onClick={() => setDraft({ ...draft, steps: draft.steps.filter((_, j) => j !== i) })} className="p-1 text-slate-400 hover:text-rose-600" aria-label="Remove step">
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-4">
                {step.variants.map((v, k) => (
                  <VariantEditor
                    key={v.id ?? `v-${k}`}
                    channel={step.channel}
                    variant={v}
                    stats={v.id ? stats[v.id] : undefined}
                    showLabel={step.variants.length > 1}
                    isFirst={i === 0}
                    onChange={(patch) => setVariant(i, k, patch)}
                    onRemove={step.variants.length > 1 ? () => setStep(i, { variants: step.variants.filter((_, j) => j !== k) }) : undefined}
                  />
                ))}
              </div>
              {step.variants.length < 5 && (
                <button
                  onClick={() => setStep(i, { variants: [...step.variants, blankVariant(LABELS.find((l) => !step.variants.some((v) => v.label === l)) ?? 'X')] })}
                  className="mt-3 text-sm font-medium text-brand-600 hover:text-brand-700"
                >
                  + Add {step.variants.length === 1 ? 'an A/B variant' : 'another variant'}
                </button>
              )}
            </Card>
          ))}
          {draft.steps.length < 10 && (
            <Button variant="secondary" onClick={() => setDraft({ ...draft, steps: [...draft.steps, { channel: 'EMAIL', delayDays: 4, variants: [blankVariant('A')] }] })}>
              <Plus size={16} /> Add follow-up
            </Button>
          )}
        </div>

        <div className="space-y-6">
          {data && <EnrollPanel sequence={data} onEnrolled={() => mutate()} />}
          <Card className="p-5">
            <h2 className="mb-2 font-medium">How messages are written</h2>
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-slate-600">
              <li>Leave <b>Message</b> empty and the AI writes a personal email from the lead&apos;s research and website audit, following your instructions.</li>
              <li>Or write the message yourself using placeholders.</li>
              <li>With two or more variants, leads are split evenly so you can compare reply rates.</li>
              <li>Follow-ups reply in the same email thread.</li>
            </ul>
            <h3 className="mb-1 mt-4 text-sm font-medium">Placeholders</h3>
            <ul className="space-y-0.5 text-xs">
              {Object.entries(OUTREACH_PLACEHOLDERS).map(([k, label]) => (
                <li key={k}><code className="rounded bg-slate-100 px-1">{`{{${k}}}`}</code> <span className="text-slate-500">{label}</span></li>
              ))}
            </ul>
          </Card>
        </div>
      </div>

      {data && <Enrollments sequenceId={data.id} steps={data.steps.length} />}
    </>
  );
}

function VariantEditor({
  channel,
  variant: v,
  stats,
  showLabel,
  isFirst,
  onChange,
  onRemove,
}: {
  channel: SequenceStep['channel'];
  variant: SequenceVariant;
  stats?: VariantStats;
  showLabel: boolean;
  isFirst: boolean;
  onChange: (p: Partial<SequenceVariant>) => void;
  onRemove?: () => void;
}) {
  return (
    <div className="rounded-lg border border-slate-200 p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {showLabel && <span className="rounded bg-slate-900 px-2 py-0.5 text-xs font-semibold text-white">Variant {v.label}</span>}
        {stats && stats.sent > 0 && (
          <span className="text-xs text-slate-500">
            {stats.sent} sent · {pct(stats.opened, stats.sent)} opened · <b className="text-slate-700">{pct(stats.replied, stats.sent)} replied</b> · {stats.interested} interested
            {stats.bounced ? ` · ${stats.bounced} bounced` : ''}
          </span>
        )}
        {onRemove && (
          <button onClick={onRemove} className="ml-auto text-xs text-slate-400 hover:text-rose-600">Remove</button>
        )}
      </div>
      {channel === 'EMAIL' ? (
        <div className="space-y-3">
          <Field label="Instructions for the AI" hint="What angle should this email take?">
            <Textarea rows={2} value={v.aiInstructions ?? ''} onChange={(e) => onChange({ aiInstructions: e.target.value })} placeholder="e.g. Mention their slow mobile site and offer a free fix list." />
          </Field>
          <Field label="Subject (optional)" hint={isFirst ? 'Empty = the AI writes one.' : 'Empty = replies in the same thread ("Re: …").'}>
            <Input value={v.subject ?? ''} onChange={(e) => onChange({ subject: e.target.value })} placeholder={isFirst ? 'e.g. Quick idea for {{company}}' : ''} />
          </Field>
          <Field label="Message (optional)" hint="Empty = the AI writes it. Filled in = sent as written, with placeholders replaced.">
            <Textarea rows={4} value={v.body ?? ''} onChange={(e) => onChange({ body: e.target.value })} placeholder={'Hi {{firstName}},\n\n…\n\nBest,\n{{senderName}}'} />
          </Field>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Approved template name" hint="From WhatsApp Manager. Required for the first message to a lead.">
            <Input value={v.waTemplateName ?? ''} onChange={(e) => onChange({ waTemplateName: e.target.value })} placeholder="bizaffix_intro" />
          </Field>
          <Field label="Template language">
            <Input value={v.waLanguage ?? ''} onChange={(e) => onChange({ waLanguage: e.target.value })} placeholder="en" />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Template parameters, in order" hint="Comma-separated placeholders for {{1}}, {{2}}… in the template body.">
              <Input value={(v.waParams ?? []).join(', ')} onChange={(e) => onChange({ waParams: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} placeholder="{{firstName}}, {{company}}" />
            </Field>
          </div>
          <p className="text-xs text-slate-500 sm:col-span-2">WhatsApp only sends to contacts marked as opted in (on the lead page), with a phone number that includes the country code.</p>
        </div>
      )}
    </div>
  );
}

function EnrollPanel({ sequence, onEnrolled }: { sequence: Sequence; onEnrolled: () => void }) {
  const [stage, setStage] = useState<LeadStage>('QUALIFIED');
  const [minScore, setMinScore] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ enrolled: { company: string; to: string }[]; skipped: { company: string; reason: string }[]; note?: string } | null>(null);

  async function enroll() {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const r = await api<typeof result>(`/outreach/sequences/${sequence.id}/enroll`, {
        method: 'POST',
        json: { filter: { stage, ...(minScore ? { minScore: Number(minScore) } : {}) } },
      });
      setResult(r);
      onEnrolled();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const s = sequence.stats.enrollments;
  return (
    <Card className="p-5">
      <h2 className="mb-1 flex items-center gap-2 font-medium"><UserPlus size={18} className="text-brand-600" /> Add leads</h2>
      <p className="mb-4 text-sm text-slate-500">Adds every matching lead that has an email address. You can also add a single lead from its page.</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Stage">
          <Select value={stage} onChange={(e) => setStage(e.target.value as LeadStage)}>
            {LEAD_STAGES.filter((x) => x !== 'WON' && x !== 'LOST').map((x) => <option key={x} value={x}>{LEAD_STAGE_LABELS[x]}</option>)}
          </Select>
        </Field>
        <Field label="Min. score">
          <Input type="number" min={0} max={100} value={minScore} onChange={(e) => setMinScore(e.target.value)} placeholder="any" />
        </Field>
      </div>
      <Button onClick={enroll} disabled={busy} className="mt-3 w-full">{busy ? 'Adding…' : 'Add matching leads'}</Button>
      <div className="mt-3"><ErrorText>{error}</ErrorText></div>
      {result && (
        <div className="mt-3 space-y-2 text-sm">
          <p className="font-medium text-emerald-700">{result.enrolled.length} lead(s) added.</p>
          {result.note && <p className="text-amber-700">{result.note}</p>}
          {result.skipped.length > 0 && (
            <details>
              <summary className="cursor-pointer text-slate-500">{result.skipped.length} skipped</summary>
              <ul className="mt-1 space-y-0.5 text-xs text-slate-500">{result.skipped.map((x, i) => <li key={i}>{x.company}: {x.reason}</li>)}</ul>
            </details>
          )}
        </div>
      )}
      <dl className="mt-4 grid grid-cols-3 gap-2 border-t border-slate-100 pt-4 text-center text-xs">
        <div><dd className="text-base font-semibold">{(s.ACTIVE ?? 0) + (s.PAUSED ?? 0)}</dd><dt className="text-slate-500">in progress</dt></div>
        <div><dd className="text-base font-semibold">{s.REPLIED ?? 0}</dd><dt className="text-slate-500">replied</dt></div>
        <div><dd className="text-base font-semibold">{sequence.stats.pendingApproval}</dd><dt className="text-slate-500">to approve</dt></div>
      </dl>
    </Card>
  );
}

function Enrollments({ sequenceId, steps }: { sequenceId: string; steps: number }) {
  const { data, mutate } = useSWR<Enrollment[]>(`/outreach/enrollments?sequenceId=${sequenceId}`, fetcher, { refreshInterval: 30_000 });
  const [error, setError] = useState('');
  if (!data) return null;

  async function act(id: string, action: 'pause' | 'resume' | 'stop') {
    setError('');
    try {
      await api(`/outreach/enrollments/${id}/${action}`, { method: 'POST' });
      await mutate();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Card className="mt-6 overflow-x-auto">
      <div className="border-b border-slate-100 px-5 py-4"><h2 className="font-medium">Leads in this sequence ({data.length})</h2></div>
      <div className="px-5"><ErrorText>{error}</ErrorText></div>
      {data.length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-500">No leads yet. Use “Add leads” or the Outreach card on a lead&apos;s page.</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-5 py-3 font-medium">Lead</th>
              <th className="px-3 py-3 font-medium">Contact</th>
              <th className="px-3 py-3 font-medium">Status</th>
              <th className="px-3 py-3 font-medium">Progress</th>
              <th className="px-3 py-3 font-medium">Next</th>
              <th className="px-5 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.map((e) => (
              <tr key={e.id}>
                <td className="px-5 py-3">
                  <Link href={`/leads/${e.lead.id}`} className="font-medium hover:text-brand-600">{e.lead.company.name}</Link>
                  <div className="mt-0.5"><StageBadge stage={e.lead.stage} /></div>
                </td>
                <td className="px-3 py-3"><p>{e.contact.name}</p><p className="text-xs text-slate-500">{e.contact.email ?? e.contact.phone}</p></td>
                <td className="px-3 py-3">
                  <EnrollmentBadge status={e.status} />
                  {e.stoppedReason && e.status !== 'ACTIVE' && <p className="mt-0.5 max-w-[14rem] text-xs text-slate-500">{e.stoppedReason}</p>}
                </td>
                <td className="px-3 py-3 tabular-nums text-slate-600">{Math.min(e.currentStep, steps)} / {steps} sent</td>
                <td className="whitespace-nowrap px-3 py-3 text-slate-500">
                  {e.status !== 'ACTIVE' ? '—' : e.nextRunAt ? (new Date(e.nextRunAt) > new Date() ? timeUntil(e.nextRunAt) : 'preparing') : 'approval / sending'}
                </td>
                <td className="whitespace-nowrap px-5 py-3 text-right">
                  {e.status === 'ACTIVE' && <button onClick={() => act(e.id, 'pause')} className="text-xs text-slate-500 hover:text-slate-800">Pause</button>}
                  {e.status === 'PAUSED' && <button onClick={() => act(e.id, 'resume')} className="text-xs text-brand-600">Resume</button>}
                  {(e.status === 'ACTIVE' || e.status === 'PAUSED') && <button onClick={() => act(e.id, 'stop')} className="ml-3 text-xs text-rose-600">Stop</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}
