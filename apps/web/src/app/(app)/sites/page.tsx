'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { CheckCircle2, ExternalLink, Globe, Pause, Play, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { AUDIT_CATEGORY_LABELS, type AuditCategory, type AuditFinding } from '@bizaffix/shared';
import { api, fetcher } from '@/lib/api';
import { scoreBg, scoreColor, timeAgo, timeUntil } from '@/lib/format';
import { Badge, Button, Card, EmptyState, ErrorText, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { SlackCard, UptimePanel, WhatsAppCard, type UptimeSite } from './uptime-panel';

interface Comparison {
  previousScore: number | null;
  score: number | null;
  scoreDelta: number | null;
  categoryDeltas: Partial<Record<AuditCategory, number>>;
  newIssues: AuditFinding[];
  fixedIssues: AuditFinding[];
  todo: string[];
  counts: { critical: number; warning: number; info: number };
}
interface Site extends UptimeSite {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  runHour: number;
  nextRunAt: string | null;
  lastRunAt: string | null;
  running: boolean;
  latest: { id: string; overallScore: number | null; scores: Partial<Record<AuditCategory, number | null>> | null; comparison: Comparison | null; completedAt: string | null } | null;
  history: { id: string; status: string; overallScore: number | null; createdAt: string; error: string | null }[];
}

function SitesView() {
  const params = useSearchParams();
  const focus = params.get('site');
  const { data, mutate } = useSWR<{ timezone: string; sites: Site[] }>('/sites', fetcher, {
    refreshInterval: (d) => (d?.sites.some((s) => s.running) ? 5000 : 30_000),
  });
  const [adding, setAdding] = useState(false);

  return (
    <>
      <PageHeader
        title="My Websites"
        description="Websites you look after. Uptime is checked every minute (alerts with the exact fault, also on Slack and WhatsApp), and a full audit runs every day."
        actions={!adding && <Button onClick={() => setAdding(true)}><Plus size={16} /> Add website</Button>}
      />
      <SlackCard />
      <WhatsAppCard />
      {adding && <AddSite timezone={data?.timezone ?? ''} onDone={async () => { setAdding(false); await mutate(); }} onCancel={() => setAdding(false)} />}
      {!data ? (
        <Spinner />
      ) : data.sites.length === 0 && !adding ? (
        <Card>
          <EmptyState
            title="No websites yet"
            description="Add bizaffix.com or a client site. It's checked right away, then every morning: SEO, speed, security, mobile, accessibility, broken links and content."
            action={<Button onClick={() => setAdding(true)}><Globe size={16} /> Add your first website</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-5">
          {data.sites.map((s) => <SiteCard key={s.id} site={s} timezone={data.timezone} highlight={s.id === focus} onChange={() => mutate()} />)}
        </div>
      )}
    </>
  );
}

export default function SitesPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <SitesView />
    </Suspense>
  );
}

function AddSite({ timezone, onDone, onCancel }: { timezone: string; onDone: () => Promise<void>; onCancel: () => void }) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [runHour, setRunHour] = useState(7);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/sites', { method: 'POST', json: { url, name: name || undefined, runHour } });
      await onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mb-6 p-5">
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
        <Field label="Website"><Input required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="bizaffix.com" /></Field>
        <Field label="Name (optional)"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Bizaffix" /></Field>
        <Field label={`Check daily at (${timezone || 'local'})`}>
          <Select value={runHour} onChange={(e) => setRunHour(Number(e.target.value))}>
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
          </Select>
        </Field>
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>{busy ? 'Adding…' : 'Add & check now'}</Button>
          <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
        </div>
        <div className="sm:col-span-4"><ErrorText>{error}</ErrorText></div>
      </form>
    </Card>
  );
}

function Trend({ history }: { history: Site['history'] }) {
  const pts = history.filter((h) => h.overallScore != null);
  if (pts.length < 2) return null;
  const w = 160;
  const h = 40;
  const x = (i: number) => (i / (pts.length - 1)) * w;
  const y = (v: number) => h - (v / 100) * h;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.overallScore!).toFixed(1)}`).join(' ');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="overflow-visible" role="img" aria-label={`Score trend over the last ${pts.length} checks`}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth={2} className="text-brand-500" />
      <circle cx={x(pts.length - 1)} cy={y(pts[pts.length - 1].overallScore!)} r={3} className="fill-brand-600" />
    </svg>
  );
}

function SiteCard({ site: s, timezone, highlight, onChange }: { site: Site; timezone: string; highlight: boolean; onChange: () => void }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const c = s.latest?.comparison ?? null;
  const lastFailed = s.history.at(-1)?.status === 'FAILED' ? s.history.at(-1) : null;

  async function act(kind: 'run' | 'toggle' | 'delete') {
    setBusy(kind);
    setError('');
    try {
      if (kind === 'run') await api(`/sites/${s.id}/run`, { method: 'POST' });
      if (kind === 'toggle') await api(`/sites/${s.id}`, { method: 'PUT', json: { url: s.url, name: s.name, runHour: s.runHour, enabled: !s.enabled, uptimeEnabled: s.uptimeEnabled, uptimeIntervalMin: s.uptimeIntervalMin, keyword: s.keyword } });
      if (kind === 'delete') {
        if (!confirm(`Stop monitoring ${s.name}? Its daily check history is deleted too.`)) return setBusy('');
        await api(`/sites/${s.id}`, { method: 'DELETE' });
      }
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  const delta = c?.scoreDelta;
  return (
    <Card className={clsx('p-5', highlight && 'ring-2 ring-brand-300')}>
      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Globe size={18} className="text-brand-600" />
            <p className="font-medium">{s.name}</p>
            {!s.enabled && <Badge className="bg-slate-100 text-slate-500">paused</Badge>}
            {s.running && <Badge className="bg-sky-100 text-sky-700">checking…</Badge>}
          </div>
          <a href={s.url} target="_blank" rel="noreferrer" className="mt-0.5 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-600">{s.url} <ExternalLink size={12} /></a>
          <p className="mt-1 text-xs text-slate-400">
            {s.latest?.completedAt ? `Checked ${timeAgo(s.latest.completedAt)}` : 'Not checked yet'}
            {s.enabled && s.nextRunAt && ` · next check ${timeUntil(s.nextRunAt)} (daily ${s.runHour}:00 ${timezone})`}
          </p>
        </div>
        <div className="flex items-center gap-4">
          <Trend history={s.history} />
          <div className="text-right">
            <p className={clsx('text-3xl font-semibold tabular-nums', scoreColor(s.latest?.overallScore))}>{s.latest?.overallScore ?? '—'}</p>
            <p className="text-xs text-slate-500">
              / 100{' '}
              {delta != null && (
                <span className={delta > 0 ? 'text-emerald-600' : delta < 0 ? 'text-rose-600' : 'text-slate-400'}>
                  {delta > 0 ? `▲${delta}` : delta < 0 ? `▼${Math.abs(delta)}` : '±0'} vs last
                </span>
              )}
            </p>
          </div>
        </div>
      </div>

      <UptimePanel site={s} onChange={onChange} />

      {lastFailed && <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">Last daily audit failed: {lastFailed.error}</p>}

      {c && (
        <div className="mt-4 grid gap-4 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <h3 className="mb-2 text-sm font-medium">What to fix today</h3>
            {c.todo.length ? (
              <ol className="space-y-1.5 text-sm">
                {c.todo.map((t, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[11px] font-semibold text-slate-600">{i + 1}</span>
                    <span>{t.startsWith('NEW · ') ? <><Badge className="mr-1 bg-rose-100 text-rose-700">new</Badge>{t.slice(6)}</> : t}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="flex items-center gap-2 text-sm text-emerald-700"><CheckCircle2 size={16} /> Nothing important to fix. Nice work.</p>
            )}
          </div>
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-rose-50 py-2"><p className="font-semibold text-rose-700">{c.counts.critical}</p><p className="text-[11px] text-rose-700/80">critical</p></div>
              <div className="rounded-lg bg-amber-50 py-2"><p className="font-semibold text-amber-700">{c.counts.warning}</p><p className="text-[11px] text-amber-700/80">warnings</p></div>
              <div className="rounded-lg bg-slate-50 py-2"><p className="font-semibold text-slate-600">{c.counts.info}</p><p className="text-[11px] text-slate-500">tips</p></div>
            </div>
            {c.newIssues.length > 0 && (
              <div><p className="text-xs font-medium text-rose-700">New since last check</p><ul className="mt-1 list-disc pl-4 text-xs text-slate-600">{c.newIssues.map((f, i) => <li key={i}>{f.title}</li>)}</ul></div>
            )}
            {c.fixedIssues.length > 0 && (
              <div><p className="text-xs font-medium text-emerald-700">Fixed since last check</p><ul className="mt-1 list-disc pl-4 text-xs text-slate-600">{c.fixedIssues.map((f, i) => <li key={i}>{f.title}</li>)}</ul></div>
            )}
            {Object.keys(c.categoryDeltas).length > 0 && (
              <p className="text-xs text-slate-500">
                {(Object.entries(c.categoryDeltas) as [AuditCategory, number][]).map(([k, v]) => `${AUDIT_CATEGORY_LABELS[k]} ${v > 0 ? '+' : ''}${v}`).join(' · ')}
              </p>
            )}
          </div>
        </div>
      )}

      {s.latest?.scores && (
        <div className="mt-4 grid grid-cols-4 gap-2 sm:grid-cols-8">
          {(Object.entries(s.latest.scores) as [AuditCategory, number | null][]).map(([k, v]) => (
            <div key={k} className="text-center">
              <div className="h-1.5 rounded-full bg-slate-100"><div className={clsx('h-1.5 rounded-full', scoreBg(v))} style={{ width: `${v ?? 0}%` }} /></div>
              <p className="mt-1 text-[11px] text-slate-500">{AUDIT_CATEGORY_LABELS[k]} {v ?? '—'}</p>
            </div>
          ))}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
        <Button variant="secondary" onClick={() => act('run')} disabled={!!busy || s.running}><RefreshCw size={16} className={s.running ? 'animate-spin' : ''} /> {s.running ? 'Checking…' : 'Check now'}</Button>
        {s.latest && <Link href={`/audits/${s.latest.id}`}><Button variant="secondary">Full report</Button></Link>}
        <Button variant="ghost" onClick={() => act('toggle')} disabled={!!busy}>{s.enabled ? <><Pause size={16} /> Pause daily check</> : <><Play size={16} /> Resume</>}</Button>
        <Button variant="ghost" onClick={() => act('delete')} disabled={!!busy} aria-label="Remove website" className="ml-auto text-slate-400 hover:text-rose-600"><Trash2 size={16} /></Button>
      </div>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}
