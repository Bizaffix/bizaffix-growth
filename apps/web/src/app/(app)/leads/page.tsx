'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { Columns3, List, Plus } from 'lucide-react';
import { INBOUND_SOURCE_KEYS, LEAD_PRIORITIES, LEAD_SOURCE_GROUPS, LEAD_STAGES, LEAD_STAGE_LABELS, leadSourceGroup, leadSourceLabel, type LeadStage } from '@bizaffix/shared';
import { api, fetcher } from '@/lib/api';
import { money, timeAgo } from '@/lib/format';
import type { Lead } from '@/lib/types';
import { Badge, Button, Card, EmptyState, Input, PageHeader, PriorityBadge, Select, Spinner, StageBadge } from '@/components/ui';
import { NewLeadDialog } from './new-lead-dialog';

/** The latest enquiry's source, or else where the company first came from. Enquiries the person sent themselves stand out. */
function SourceBadge({ lead }: { lead: Lead }) {
  const source = lead.lastInboundSource ?? lead.company.source;
  const group = leadSourceGroup(source);
  const inbound = !!group && INBOUND_SOURCE_KEYS.includes(group.key);
  return <Badge className={inbound ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}>{leadSourceLabel(source)}</Badge>;
}

interface LeadPage {
  items: Lead[];
  total: number;
}

function LeadsView() {
  const router = useRouter();
  const params = useSearchParams();
  const [view, setView] = useState<'table' | 'board'>('table');
  const [q, setQ] = useState('');
  const [stage, setStage] = useState('');
  const [priority, setPriority] = useState('');
  const [source, setSource] = useState('');
  const [showNew, setShowNew] = useState(params.get('new') === '1');

  const qs = new URLSearchParams({ pageSize: '200', ...(q && { q }), ...(stage && { stage }), ...(priority && { priority }), ...(source && { source }) });
  const { data, error, mutate } = useSWR<LeadPage>(`/leads?${qs}`, fetcher, { keepPreviousData: true });

  async function moveStage(lead: Lead, next: LeadStage) {
    await mutate(
      async (cur) => {
        await api(`/leads/${lead.id}`, { method: 'PATCH', json: { stage: next } });
        return cur && { ...cur, items: cur.items.map((l) => (l.id === lead.id ? { ...l, stage: next } : l)) };
      },
      { revalidate: true },
    );
  }

  return (
    <>
      <PageHeader
        title="CRM & Pipeline"
        description="Every prospect from discovery to won, in one place."
        actions={
          <>
            <div className="flex rounded-lg border border-slate-200 bg-white p-0.5">
              {(['table', 'board'] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setView(v)}
                  className={clsx('flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm', view === v ? 'bg-slate-100 font-medium' : 'text-slate-500')}
                >
                  {v === 'table' ? <List size={16} /> : <Columns3 size={16} />} {v === 'table' ? 'Table' : 'Board'}
                </button>
              ))}
            </div>
            <Button onClick={() => setShowNew(true)}>
              <Plus size={16} /> New lead
            </Button>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap gap-2">
        <Input placeholder="Search company or domain…" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-xs" />
        {view === 'table' && (
          <Select value={stage} onChange={(e) => setStage(e.target.value)} className="w-auto">
            <option value="">All stages</option>
            {LEAD_STAGES.map((s) => <option key={s} value={s}>{LEAD_STAGE_LABELS[s]}</option>)}
          </Select>
        )}
        <Select value={priority} onChange={(e) => setPriority(e.target.value)} className="w-auto">
          <option value="">All priorities</option>
          {LEAD_PRIORITIES.map((p) => <option key={p} value={p}>{p.toLowerCase()}</option>)}
        </Select>
        <Select aria-label="Source" value={source} onChange={(e) => setSource(e.target.value)} className="w-auto">
          <option value="">All sources</option>
          {LEAD_SOURCE_GROUPS.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
        </Select>
      </div>

      {error && <p className="text-rose-600">{error.message}</p>}
      {!data ? (
        <Spinner />
      ) : data.items.length === 0 ? (
        <Card>
          <EmptyState
            title={q || stage || priority || source ? 'No leads match these filters' : 'No leads yet'}
            description={q || stage || priority || source ? 'Change or clear the search and filters to see more leads.' : 'Add a lead manually, or audit a website and convert it into a lead.'}
            action={<Button onClick={() => setShowNew(true)}><Plus size={16} /> New lead</Button>}
          />
        </Card>
      ) : view === 'table' ? (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-5 py-3 font-medium">Company</th>
                <th className="px-3 py-3 font-medium">Stage</th>
                <th className="px-3 py-3 font-medium">Priority</th>
                <th className="px-3 py-3 font-medium">Source</th>
                <th className="px-3 py-3 font-medium">Industry</th>
                <th className="px-3 py-3 font-medium">Location</th>
                <th className="px-3 py-3 text-right font-medium">Value</th>
                <th className="px-5 py-3 text-right font-medium">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((l) => (
                <tr key={l.id} onClick={() => router.push(`/leads/${l.id}`)} className="cursor-pointer hover:bg-slate-50">
                  <td className="px-5 py-3">
                    <p className="font-medium">{l.company.name}</p>
                    <p className="text-xs text-slate-500">{l.company.domain ?? '—'}</p>
                  </td>
                  <td className="px-3 py-3"><StageBadge stage={l.stage} /></td>
                  <td className="px-3 py-3"><PriorityBadge priority={l.priority} /></td>
                  <td className="px-3 py-3"><SourceBadge lead={l} /></td>
                  <td className="px-3 py-3 text-slate-600">{l.company.industry ?? '—'}</td>
                  <td className="px-3 py-3 text-slate-600">{[l.company.city, l.company.country].filter(Boolean).join(', ') || '—'}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{money(l.dealValue, l.currency)}</td>
                  <td className="px-5 py-3 text-right text-slate-500">{timeAgo(l.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">{data.total} lead(s)</p>
        </Card>
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-4">
          {LEAD_STAGES.map((s) => {
            const items = data.items.filter((l) => l.stage === s);
            const total = items.reduce((sum, l) => sum + Number(l.dealValue ?? 0), 0);
            return (
              <div key={s} className="w-64 shrink-0 rounded-xl bg-slate-100/70 p-2">
                <div className="flex items-center justify-between px-2 py-1.5">
                  <p className="text-sm font-medium">{LEAD_STAGE_LABELS[s]} <span className="text-slate-400">{items.length}</span></p>
                  <p className="text-xs text-slate-500">{total ? money(total) : ''}</p>
                </div>
                <div className="space-y-2">
                  {items.map((l) => (
                    <div key={l.id} className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
                      <Link href={`/leads/${l.id}`} className="block font-medium hover:text-brand-600">{l.company.name}</Link>
                      <p className="text-xs text-slate-500">{l.company.industry ?? l.company.domain ?? ''}</p>
                      <div className="mt-2"><SourceBadge lead={l} /></div>
                      <div className="mt-2 flex items-center justify-between">
                        <PriorityBadge priority={l.priority} />
                        <span className="text-xs tabular-nums text-slate-600">{money(l.dealValue, l.currency)}</span>
                      </div>
                      <Select
                        aria-label="Move to stage"
                        value={l.stage}
                        onChange={(e) => moveStage(l, e.target.value as LeadStage)}
                        className="mt-2 py-1 text-xs"
                      >
                        {LEAD_STAGES.map((x) => <option key={x} value={x}>{LEAD_STAGE_LABELS[x]}</option>)}
                      </Select>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showNew && (
        <NewLeadDialog
          onClose={() => setShowNew(false)}
          onCreated={(lead) => {
            setShowNew(false);
            router.push(`/leads/${lead.id}`);
          }}
        />
      )}
    </>
  );
}

export default function LeadsPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <LeadsView />
    </Suspense>
  );
}
