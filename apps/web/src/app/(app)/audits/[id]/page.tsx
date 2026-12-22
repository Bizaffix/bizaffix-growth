'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { AlertCircle, AlertTriangle, ArrowLeft, Info, Layers, Printer, Sparkles, UserPlus } from 'lucide-react';
import { AUDIT_CATEGORIES, AUDIT_CATEGORY_LABELS, type AuditCategory, type Severity, type TechItem } from '@bizaffix/shared';
import { api, fetcher } from '@/lib/api';
import { scoreBg, scoreColor } from '@/lib/format';
import type { Audit } from '@/lib/types';
import { Button, Card, ErrorText, Spinner } from '@/components/ui';
import { ScoreRing } from '@/components/score-ring';

const SEVERITY: Record<Severity, { icon: typeof Info; cls: string; label: string }> = {
  critical: { icon: AlertCircle, cls: 'text-rose-600 bg-rose-50', label: 'Critical' },
  warning: { icon: AlertTriangle, cls: 'text-amber-600 bg-amber-50', label: 'Warning' },
  info: { icon: Info, cls: 'text-sky-600 bg-sky-50', label: 'Suggestion' },
};

/** "Built with": detected CMS, framework, hosting, analytics… grouped by category. */
function TechStackCard({ stack }: { stack: TechItem[] | null }) {
  if (stack === null) return null; // audit ran before stack detection existed
  const groups = new Map<string, TechItem[]>();
  for (const t of stack) groups.set(t.category, [...(groups.get(t.category) ?? []), t]);

  return (
    <Card className="mt-6 p-6">
      <h2 className="mb-1 flex items-center gap-2 font-medium"><Layers size={18} className="text-brand-600" /> Built with</h2>
      <p className="mb-4 text-xs text-slate-500">Technology detected on the homepage. Sites can hide some tools, so this list may be incomplete.</p>
      {stack.length === 0 ? (
        <p className="text-sm text-slate-500">No common platforms or tools were detected. The site may be custom-built or hide its technology.</p>
      ) : (
        <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
          {[...groups].map(([category, items]) => (
            <div key={category}>
              <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{category}</dt>
              <dd className="mt-1 flex flex-wrap gap-1.5">
                {items.map((t) => (
                  <span key={t.name} title={`Detected from: ${t.evidence}`} className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-sm text-slate-800">
                    {t.name}
                    {t.version && <span className="ml-1 tabular-nums text-slate-500">{t.version}</span>}
                  </span>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  );
}

export default function AuditReportPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [filter, setFilter] = useState<AuditCategory | 'all'>('all');
  const [convertError, setConvertError] = useState('');
  const { data: a, error } = useSWR<Audit>(`/audits/${id}`, fetcher, {
    refreshInterval: (d) => (d && (d.status === 'QUEUED' || d.status === 'RUNNING') ? 2500 : 0),
  });

  if (error) return <p className="text-rose-600">{error.message}</p>;
  if (!a) return <Spinner />;

  const host = a.url.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const back = (
    <Link href="/audits" className="no-print mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
      <ArrowLeft size={16} /> All audits
    </Link>
  );

  if (a.status === 'QUEUED' || a.status === 'RUNNING') {
    return (
      <>
        {back}
        <Card className="flex flex-col items-center gap-4 px-6 py-16 text-center">
          <Spinner />
          <div>
            <p className="font-medium">Auditing {host}…</p>
            <p className="mt-1 text-sm text-slate-500">Crawling pages, checking security and SEO, and measuring performance. This usually takes under a minute.</p>
          </div>
        </Card>
      </>
    );
  }

  if (a.status === 'FAILED') {
    return (
      <>
        {back}
        <Card className="px-6 py-12 text-center">
          <p className="font-medium text-rose-700">The audit of {host} failed</p>
          <p className="mt-2 text-sm text-slate-500">{a.error}</p>
        </Card>
      </>
    );
  }

  const findings = (a.findings ?? []).filter((f) => filter === 'all' || f.category === filter);
  const counts = { critical: 0, warning: 0, info: 0 };
  a.findings?.forEach((f) => counts[f.severity]++);
  const leadId = a.company?.leads[0]?.id;

  async function convert() {
    setConvertError('');
    try {
      const lead = await api<{ id: string }>(`/audits/${id}/convert-to-lead`, { method: 'POST' });
      router.push(`/leads/${lead.id}`);
    } catch (e) {
      setConvertError((e as Error).message);
    }
  }

  return (
    <>
      {back}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm text-slate-500">Website audit report</p>
          <h1 className="text-2xl font-semibold">{host}</h1>
          <p className="text-xs text-slate-500">{a.completedAt && new Date(a.completedAt).toLocaleString()}</p>
        </div>
        <div className="no-print flex gap-2">
          {leadId ? (
            <Link href={`/leads/${leadId}`}><Button variant="secondary">View lead</Button></Link>
          ) : (
            <Button variant="secondary" onClick={convert}><UserPlus size={16} /> Create lead</Button>
          )}
          <Button onClick={() => window.print()}><Printer size={16} /> Save as PDF</Button>
        </div>
      </div>
      <ErrorText>{convertError}</ErrorText>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="flex flex-col items-center justify-center gap-3 p-6">
          <ScoreRing score={a.overallScore} />
          <p className="text-sm text-slate-500">Overall score</p>
          <div className="flex gap-4 text-xs">
            <span className="text-rose-600">{counts.critical} critical</span>
            <span className="text-amber-600">{counts.warning} warnings</span>
            <span className="text-sky-600">{counts.info} suggestions</span>
          </div>
        </Card>
        <Card className="p-6 lg:col-span-2">
          <h2 className="mb-4 font-medium">Category scores</h2>
          <div className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
            {AUDIT_CATEGORIES.map((c) => {
              const s = a.scores?.[c] ?? null;
              return (
                <div key={c}>
                  <div className="mb-1 flex justify-between text-sm">
                    <span>{AUDIT_CATEGORY_LABELS[c]}</span>
                    <span className={clsx('font-medium tabular-nums', scoreColor(s))}>{s ?? 'n/a'}</span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100">
                    <div className={clsx('h-2 rounded-full', scoreBg(s))} style={{ width: `${s ?? 0}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
          {a.scores?.performance == null && (
            <p className="mt-4 text-xs text-slate-500">Performance needs Google PageSpeed data, which was unavailable for this run. Add a PAGESPEED_API_KEY for reliable results.</p>
          )}
        </Card>
      </div>

      <TechStackCard stack={a.techStack} />

      {a.aiSummary && (
        <Card className="mt-6 p-6">
          <h2 className="mb-3 flex items-center gap-2 font-medium"><Sparkles size={18} className="text-brand-600" /> Summary</h2>
          <p className="text-sm leading-relaxed text-slate-700">{a.aiSummary.executiveSummary}</p>
          <h3 className="mt-5 text-sm font-medium">Top priorities</h3>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-slate-700">
            {a.aiSummary.topPriorities.map((p, i) => <li key={i}>{p}</li>)}
          </ol>
          <div className="no-print mt-5 rounded-lg bg-brand-50 p-4 text-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-brand-700">Suggested outreach opener (internal)</p>
            <p className="mt-1 text-slate-700">{a.aiSummary.outreachHook}</p>
          </div>
        </Card>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-4">
            <h2 className="mr-auto font-medium">Findings</h2>
            <div className="no-print flex flex-wrap gap-1">
              {(['all', ...AUDIT_CATEGORIES] as const).map((c) => (
                <button
                  key={c}
                  onClick={() => setFilter(c)}
                  className={clsx('rounded-md px-2 py-1 text-xs', filter === c ? 'bg-slate-900 text-white' : 'text-slate-500 hover:bg-slate-100')}
                >
                  {c === 'all' ? 'All' : AUDIT_CATEGORY_LABELS[c]}
                </button>
              ))}
            </div>
          </div>
          {findings.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm text-slate-500">No issues in this category.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {findings.map((f, i) => {
                const S = SEVERITY[f.severity];
                return (
                  <li key={i} className="flex gap-3 px-5 py-4">
                    <div className={clsx('h-fit rounded-lg p-1.5', S.cls)}><S.icon size={16} /></div>
                    <div className="min-w-0">
                      <p className="font-medium">{f.title}</p>
                      <p className="mt-0.5 break-words text-sm text-slate-600">{f.detail}</p>
                      <p className="mt-1 text-sm text-slate-800"><span className="font-medium">Fix: </span>{f.recommendation}</p>
                      <p className="mt-1 text-xs text-slate-400">{AUDIT_CATEGORY_LABELS[f.category]} · {S.label}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        <Card className="h-fit p-5">
          <h2 className="mb-3 font-medium">How Bizaffix can help</h2>
          {a.recommendedServices?.length ? (
            <ul className="space-y-3">
              {a.recommendedServices.map((s) => (
                <li key={s.key} className="rounded-lg border border-slate-200 p-3">
                  <p className="text-sm font-medium">{s.name}</p>
                  <p className="mt-1 text-xs text-slate-500">{s.reason}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">No major gaps found.</p>
          )}
        </Card>
      </div>
    </>
  );
}
