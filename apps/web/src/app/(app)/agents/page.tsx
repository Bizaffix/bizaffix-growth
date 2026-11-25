'use client';

import useSWR from 'swr';
import clsx from 'clsx';
import { fetcher } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import type { AgentRun } from '@/lib/types';
import { Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui';

const AGENTS = [
  { key: 'website-audit', name: 'Website Audit Agent', dept: 'Website Intelligence', status: 'live', desc: 'Crawls a site, scores 8 categories and writes the report.' },
  { key: 'maps-discovery', name: 'Google Maps Agent', dept: 'Lead Generation', status: 'live', desc: 'Discovers local businesses by industry and city via the Places API and flags opportunities.' },
  { key: 'company-research', name: 'Company Research Agent', dept: 'Lead Generation', status: 'live', desc: 'Reads a company’s website: services, size, contacts, socials, tech and likely needs.' },
  { key: 'lead-qualification', name: 'Lead Qualification Agent', dept: 'Lead Generation', status: 'live', desc: 'Scores every lead 0–100 (High / Medium / Low) with readable reasons.' },
  { key: 'autopilot', name: 'Autopilot', dept: 'Lead Generation → Outreach', status: 'live', desc: 'Searches the map daily, imports new businesses, and adds qualified leads to your outreach sequence.' },
  { key: 'outreach-writer', name: 'Outreach Writer Agent', dept: 'Outreach', status: 'live', desc: 'Writes personal first emails and follow-ups from research and audit findings, per A/B variant.' },
  { key: 'reply-classifier', name: 'Reply Classifier Agent', dept: 'Outreach', status: 'live', desc: 'Sorts replies (interested, question, not interested, out of office, unsubscribe) and moves the lead.' },
];

export default function AgentsPage() {
  const { data } = useSWR<AgentRun[]>('/agents/runs', fetcher, { refreshInterval: 10_000 });

  return (
    <>
      <PageHeader title="AI Agents" description="Every agent run is logged with its input, output and errors." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {AGENTS.map((a) => (
          <Card key={a.key} className="p-5">
            <div className="flex items-start justify-between gap-2">
              <p className="font-medium">{a.name}</p>
              <Badge className={a.status === 'live' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}>
                {a.status === 'live' ? 'Live' : 'Next'}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-slate-500">{a.dept}</p>
            <p className="mt-3 text-sm text-slate-600">{a.desc}</p>
          </Card>
        ))}
      </div>

      <Card className="mt-6 overflow-x-auto">
        <div className="border-b border-slate-100 px-5 py-4"><h2 className="font-medium">Run log</h2></div>
        {!data ? (
          <div className="p-5"><Spinner /></div>
        ) : data.length === 0 ? (
          <EmptyState title="No agent runs yet" />
        ) : (
          <table className="w-full min-w-[600px] text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-5 py-2 font-medium">Agent</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Duration</th>
                <th className="px-3 py-2 font-medium">Error</th>
                <th className="px-5 py-2 text-right font-medium">Started</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.map((r) => (
                <tr key={r.id}>
                  <td className="px-5 py-2.5 font-medium">{r.agent}</td>
                  <td className="px-3 py-2.5">
                    <Badge className={clsx(r.status === 'SUCCEEDED' && 'bg-emerald-100 text-emerald-700', r.status === 'FAILED' && 'bg-rose-100 text-rose-700', r.status === 'RUNNING' && 'bg-sky-100 text-sky-700')}>
                      {r.status.toLowerCase()}
                    </Badge>
                  </td>
                  <td className="px-3 py-2.5 tabular-nums text-slate-600">
                    {r.finishedAt ? `${((new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime()) / 1000).toFixed(1)}s` : '—'}
                  </td>
                  <td className="max-w-xs truncate px-3 py-2.5 text-slate-500" title={r.error ?? ''}>{r.error ?? ''}</td>
                  <td className="px-5 py-2.5 text-right text-slate-500">{timeAgo(r.startedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
