'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import useSWR from 'swr';
import { ArrowRight, Pause, Play, Plus, Rocket, Trash2, Zap } from 'lucide-react';
import { api, ApiError, fetcher } from '@/lib/api';
import { timeAgo, timeUntil } from '@/lib/format';
import type { SequenceListItem } from '@/lib/types';
import { Badge, Button, Card, EmptyState, ErrorText, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';

interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  source: 'openstreetmap' | 'google_maps';
  query: string;
  location: string;
  onlyWithoutWebsite: boolean;
  maxNewLeads: number;
  minScore: number;
  sequenceId: string | null;
  runHour: number;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastResult: { ok: boolean; found?: number; new?: number; imported?: number; error?: string } | null;
  sequence: { id: string; name: string; status: string } | null;
  funnel: { found: number; qualified: number; enrolled: number; replied: number; interested: number };
}

const blank = {
  name: '',
  enabled: true,
  source: 'openstreetmap' as Rule['source'],
  query: '',
  location: '',
  onlyWithoutWebsite: false,
  maxNewLeads: 10,
  minScore: 60,
  sequenceId: '' as string | null,
  runHour: 9,
};

const STEPS = ['Search map daily', 'Import new businesses', 'Research, audit, score', 'Add qualified leads to sequence', 'You approve 1st email', 'Follow-ups & reply sorting'];

export default function AutopilotPage() {
  const { data, mutate } = useSWR<{ timezone: string; rules: Rule[] }>('/autopilot/rules', fetcher, { refreshInterval: 30_000 });
  const { data: sequences } = useSWR<SequenceListItem[]>('/outreach/sequences', fetcher);
  const [editing, setEditing] = useState<(typeof blank & { id?: string }) | null>(null);

  return (
    <>
      <PageHeader
        title="Autopilot"
        description="Finds new businesses every day and moves the good ones into outreach automatically. You only approve each first email and handle interested replies."
        actions={!editing && <Button onClick={() => setEditing({ ...blank })}><Plus size={16} /> New autopilot</Button>}
      />

      <Card className="mb-6 p-4">
        <ol className="flex flex-wrap items-center gap-x-2 gap-y-2 text-xs text-slate-600">
          {STEPS.map((s, i) => (
            <li key={s} className="flex items-center gap-2">
              <span className={`rounded-full px-2.5 py-1 ${i === 4 ? 'bg-amber-100 text-amber-800' : 'bg-slate-100'}`}>{s}</span>
              {i < STEPS.length - 1 && <ArrowRight size={14} className="text-slate-300" />}
            </li>
          ))}
        </ol>
      </Card>

      {editing && (
        <RuleForm
          initial={editing}
          sequences={sequences ?? []}
          timezone={data?.timezone ?? ''}
          onCancel={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await mutate();
          }}
        />
      )}

      {!data ? (
        <Spinner />
      ) : data.rules.length === 0 && !editing ? (
        <Card>
          <EmptyState
            title="No autopilot yet"
            description="Create one, e.g. “dental clinic” in “Dubai”, 10 new businesses a day, into your outreach sequence."
            action={<Button onClick={() => setEditing({ ...blank })}><Rocket size={16} /> Create autopilot</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-4">
          {data.rules.map((r) => (
            <RuleCard
              key={r.id}
              rule={r}
              timezone={data.timezone}
              onEdit={() => setEditing({ ...r, sequenceId: r.sequenceId ?? '' })}
              onChange={() => mutate()}
            />
          ))}
        </div>
      )}
    </>
  );
}

function RuleCard({ rule: r, timezone, onEdit, onChange }: { rule: Rule; timezone: string; onEdit: () => void; onChange: () => void }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  async function act(kind: 'run' | 'toggle' | 'delete') {
    setBusy(kind);
    setError('');
    setInfo('');
    try {
      if (kind === 'run') {
        const s = await api<{ found: number; new: number; imported: number }>(`/autopilot/rules/${r.id}/run`, { method: 'POST' });
        setInfo(`Found ${s.found}, ${s.new} new, imported ${s.imported}. Qualified ones join the sequence in about 10 minutes.`);
      }
      if (kind === 'toggle') {
        const { id: _id, funnel: _f, sequence: _s, nextRunAt: _n, lastRunAt: _l, lastResult: _r, ...body } = r;
        await api(`/autopilot/rules/${r.id}`, { method: 'PUT', json: { ...body, enabled: !r.enabled } });
      }
      if (kind === 'delete') {
        if (!confirm(`Delete autopilot "${r.name}"? Leads it already found stay in the CRM.`)) return setBusy('');
        await api(`/autopilot/rules/${r.id}`, { method: 'DELETE' });
      }
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  const f = r.funnel;
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Zap size={18} className={r.enabled ? 'text-brand-600' : 'text-slate-300'} />
            <p className="font-medium">{r.name}</p>
            <Badge className={r.enabled ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}>{r.enabled ? 'on' : 'paused'}</Badge>
          </div>
          <p className="mt-1 text-sm text-slate-500">
            “{r.query}” in {r.location} · {r.source === 'openstreetmap' ? 'OpenStreetMap' : 'Google Maps'} · up to {r.maxNewLeads} new/day · score ≥ {r.minScore}
            {r.onlyWithoutWebsite ? ' · no-website only' : ''}
          </p>
          <p className="mt-0.5 text-sm text-slate-500">
            Sequence:{' '}
            {r.sequence ? (
              <Link href={`/outreach/sequences/${r.sequence.id}`} className="text-brand-600">{r.sequence.name}</Link>
            ) : (
              <span className="text-amber-700">none, so leads are found but not emailed</span>
            )}
            {r.sequence && r.sequence.status !== 'ACTIVE' && <span className="text-amber-700"> ({r.sequence.status.toLowerCase()}: activate it to send)</span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => act('run')} disabled={!!busy}><Play size={16} /> {busy === 'run' ? 'Running…' : 'Run now'}</Button>
          <Button variant="secondary" onClick={() => act('toggle')} disabled={!!busy}>{r.enabled ? <><Pause size={16} /> Pause</> : <><Play size={16} /> Turn on</>}</Button>
          <Button variant="ghost" onClick={onEdit}>Edit</Button>
          <Button variant="ghost" onClick={() => act('delete')} aria-label="Delete" className="text-slate-400 hover:text-rose-600"><Trash2 size={16} /></Button>
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-5 gap-2 text-center">
        {[
          ['Found', f.found],
          ['Qualified', f.qualified],
          ['In outreach', f.enrolled],
          ['Replied', f.replied],
          ['Interested', f.interested],
        ].map(([label, n]) => (
          <div key={label} className="rounded-lg bg-slate-50 px-2 py-2">
            <dd className="text-lg font-semibold tabular-nums">{n}</dd>
            <dt className="text-[11px] text-slate-500">{label}</dt>
          </div>
        ))}
      </dl>

      <p className="mt-3 text-xs text-slate-500">
        {r.enabled && r.nextRunAt ? `Next run ${timeUntil(r.nextRunAt)} (daily at ${r.runHour}:00 ${timezone})` : 'Paused'}
        {r.lastRunAt && ` · last run ${timeAgo(r.lastRunAt)}: `}
        {r.lastResult && (r.lastResult.ok ? `${r.lastResult.found} found, ${r.lastResult.imported} imported` : <span className="text-rose-600">{r.lastResult.error} (retrying in 1h)</span>)}
      </p>
      {info && <p className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{info}</p>}
      <div className="mt-2"><ErrorText>{error}</ErrorText></div>
    </Card>
  );
}

function RuleForm({
  initial,
  sequences,
  timezone,
  onCancel,
  onSaved,
}: {
  initial: typeof blank & { id?: string };
  sequences: SequenceListItem[];
  timezone: string;
  onCancel: () => void;
  onSaved: () => Promise<void>;
}) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<typeof blank>) => setV({ ...v, ...patch });

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const { id, ...body } = v;
    try {
      await api(id ? `/autopilot/rules/${id}` : '/autopilot/rules', {
        method: id ? 'PUT' : 'POST',
        json: { ...body, name: body.name || `${body.query} in ${body.location}`, sequenceId: body.sequenceId || null },
      });
      await onSaved();
    } catch (err) {
      const b = err instanceof ApiError ? (err.body as { issues?: { path: string; message: string }[] }) : null;
      setError(b?.issues?.map((i) => `${i.path}: ${i.message}`).join(', ') || (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const usable = sequences.filter((s) => s.status !== 'ARCHIVED');
  return (
    <Card className="mb-6 p-5">
      <h2 className="mb-4 font-medium">{v.id ? 'Edit autopilot' : 'New autopilot'}</h2>
      <form onSubmit={save} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="What kind of business?"><Input required value={v.query} onChange={(e) => set({ query: e.target.value })} placeholder="dental clinic" /></Field>
        <Field label="Where?"><Input required value={v.location} onChange={(e) => set({ location: e.target.value })} placeholder="Dubai" /></Field>
        <Field label="Search with">
          <Select value={v.source} onChange={(e) => set({ source: e.target.value as Rule['source'] })}>
            <option value="openstreetmap">OpenStreetMap (free)</option>
            <option value="google_maps">Google Maps (needs key)</option>
          </Select>
        </Field>
        <Field label="Outreach sequence" hint="Qualified leads are added here. The first email waits for your approval.">
          <Select value={v.sequenceId ?? ''} onChange={(e) => set({ sequenceId: e.target.value })}>
            <option value="">None (find leads only)</option>
            {usable.map((s) => <option key={s.id} value={s.id}>{s.name}{s.status !== 'ACTIVE' ? ` (${s.status.toLowerCase()})` : ''}</option>)}
          </Select>
        </Field>
        <Field label="New businesses per day"><Input type="number" min={1} max={50} value={v.maxNewLeads} onChange={(e) => set({ maxNewLeads: Number(e.target.value) })} /></Field>
        <Field label="Minimum score to email" hint="0–100. 60 = only Qualified leads."><Input type="number" min={0} max={100} value={v.minScore} onChange={(e) => set({ minScore: Number(e.target.value) })} /></Field>
        <Field label={`Run every day at (${timezone || 'local time'})`}>
          <Select value={v.runHour} onChange={(e) => set({ runHour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
          </Select>
        </Field>
        <Field label="Name (optional)"><Input value={v.name} onChange={(e) => set({ name: e.target.value })} placeholder={v.query && v.location ? `${v.query} in ${v.location}` : 'Dentists Dubai'} /></Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-600">
          <input type="checkbox" checked={v.onlyWithoutWebsite} onChange={(e) => set({ onlyWithoutWebsite: e.target.checked })} className="rounded" />
          Only businesses without a website
        </label>
        <div className="sm:col-span-2 lg:col-span-3"><ErrorText>{error}</ErrorText></div>
        <div className="flex gap-2 sm:col-span-2 lg:col-span-3">
          <Button type="submit" disabled={busy}><Rocket size={16} /> {busy ? 'Saving…' : v.id ? 'Save' : 'Start autopilot'}</Button>
          <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
        </div>
        {v.onlyWithoutWebsite && (
          <p className="text-xs text-amber-700 sm:col-span-2 lg:col-span-3">
            Businesses without a website usually have no public email, so most can&apos;t be emailed automatically. They&apos;ll still be added to the CRM for calls.
            {v.source === 'openstreetmap' && ' On OpenStreetMap this means "no website listed on the map": many of these businesses do have one, so check before pitching a new website.'}
          </p>
        )}
      </form>
    </Card>
  );
}
