'use client';

import Link from 'next/link';
import useSWR from 'swr';
import { Bot, User } from 'lucide-react';
import { fetcher } from '@/lib/api';
import { money, scoreColor, timeAgo } from '@/lib/format';
import type { Overview } from '@/lib/types';
import { Card, EmptyState, PageHeader, Spinner } from '@/components/ui';

export default function DashboardPage() {
  const { data, error } = useSWR<Overview>('/dashboard/overview', fetcher, { refreshInterval: 30_000 });

  if (error) return <p className="text-rose-600">Could not load the dashboard: {error.message}</p>;
  if (!data) return <Spinner />;
  const t = data.totals;

  const kpis = [
    { label: 'Total leads', value: t.leads, sub: `${t.newLeads30d} new in 30 days` },
    { label: 'Qualified', value: t.qualified, sub: 'Qualified or further' },
    { label: 'Interested', value: t.interested, sub: 'Active opportunities' },
    { label: 'Meetings booked', value: t.meetingsBooked, sub: 'Currently at this stage' },
    { label: 'Deals won', value: t.won, sub: money(t.revenueWon) + ' revenue' },
    { label: 'Website audits', value: t.auditsCompleted, sub: t.avgAuditScore != null ? `Avg score ${t.avgAuditScore}` : 'No audits yet' },
  ];

  return (
    <>
      <PageHeader title="Overview" description="Live numbers from your CRM and AI agents." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {kpis.map((k) => (
          <Card key={k.label} className="p-5">
            <p className="text-sm text-slate-500">{k.label}</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums">{k.value}</p>
            <p className="mt-1 text-xs text-slate-500">{k.sub}</p>
          </Card>
        ))}
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="border-b border-slate-100 px-5 py-4">
            <h2 className="font-medium">Recent activity</h2>
          </div>
          {data.recentActivity.length === 0 ? (
            <EmptyState
              title="Nothing here yet"
              description="Run a website audit or add your first lead to get started."
              action={<Link href="/audits" className="text-sm font-medium text-brand-600">Run an audit →</Link>}
            />
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.recentActivity.map((a) => (
                <li key={a.id} className="flex items-start gap-3 px-5 py-3">
                  <div className={`mt-0.5 rounded-full p-1.5 ${a.actorType === 'AGENT' ? 'bg-brand-50 text-brand-600' : 'bg-slate-100 text-slate-500'}`}>
                    {a.actorType === 'AGENT' ? <Bot size={14} /> : <User size={14} />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">
                      {a.lead && (
                        <Link href={`/leads/${a.lead.id}`} className="font-medium hover:text-brand-600">
                          {a.lead.company.name}:{' '}
                        </Link>
                      )}
                      {a.content}
                    </p>
                    <p className="text-xs text-slate-400">{timeAgo(a.createdAt)}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-5">
          <h2 className="font-medium">Quick actions</h2>
          <div className="mt-4 space-y-2 text-sm">
            <Link href="/audits" className="block rounded-lg border border-slate-200 px-4 py-3 hover:border-brand-500">
              <p className="font-medium">Audit a website</p>
              <p className="text-slate-500">Score any site and get an AI report.</p>
            </Link>
            <Link href="/leads?new=1" className="block rounded-lg border border-slate-200 px-4 py-3 hover:border-brand-500">
              <p className="font-medium">Add a lead</p>
              <p className="text-slate-500">Track a prospect through the pipeline.</p>
            </Link>
          </div>
          {t.avgAuditScore != null && (
            <p className="mt-6 text-sm text-slate-500">
              Average audited site score: <span className={`font-semibold ${scoreColor(t.avgAuditScore)}`}>{t.avgAuditScore}</span>
            </p>
          )}
        </Card>
      </div>
    </>
  );
}
