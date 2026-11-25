'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import useSWR from 'swr';
import { Gauge } from 'lucide-react';
import { AUDIT_CATEGORIES, AUDIT_CATEGORY_LABELS } from '@bizaffix/shared';
import { api, fetcher } from '@/lib/api';
import { scoreColor, timeAgo } from '@/lib/format';
import type { AuditListItem } from '@/lib/types';
import { Badge, Button, Card, EmptyState, ErrorText, Input, PageHeader, Spinner } from '@/components/ui';

const STATUS_STYLE = {
  QUEUED: 'bg-slate-100 text-slate-600',
  RUNNING: 'bg-sky-100 text-sky-700',
  COMPLETED: 'bg-emerald-100 text-emerald-700',
  FAILED: 'bg-rose-100 text-rose-700',
} as const;

export default function AuditsPage() {
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { data } = useSWR<AuditListItem[]>('/audits', fetcher, {
    refreshInterval: (d) => (d?.some((a) => a.status === 'QUEUED' || a.status === 'RUNNING') ? 3000 : 0),
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const audit = await api<{ id: string }>('/audits', { method: 'POST', json: { url } });
      router.push(`/audits/${audit.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Website Intelligence" description="Enter any website to get a scored audit, AI summary and recommended Bizaffix services." />

      <Card className="p-6">
        <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="example.com" required className="sm:max-w-lg" />
          <Button type="submit" disabled={busy}>
            <Gauge size={16} /> {busy ? 'Starting…' : 'Run audit'}
          </Button>
        </form>
        <div className="mt-3"><ErrorText>{error}</ErrorText></div>
        <p className="mt-3 text-xs text-slate-500">
          Checks: {AUDIT_CATEGORIES.map((c) => AUDIT_CATEGORY_LABELS[c]).join(' · ')}. Takes 20–90 seconds.
        </p>
      </Card>

      <Card className="mt-6">
        <div className="border-b border-slate-100 px-5 py-4"><h2 className="font-medium">Recent audits</h2></div>
        {!data ? (
          <div className="p-5"><Spinner /></div>
        ) : data.length === 0 ? (
          <EmptyState title="No audits yet" description="Run your first audit above." />
        ) : (
          <ul className="divide-y divide-slate-100">
            {data.map((a) => (
              <li key={a.id}>
                <Link href={`/audits/${a.id}`} className="flex items-center gap-4 px-5 py-3 hover:bg-slate-50">
                  <span className={`w-10 text-right text-lg font-semibold tabular-nums ${scoreColor(a.overallScore)}`}>
                    {a.overallScore ?? '—'}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{a.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}</p>
                    <p className="text-xs text-slate-500">{a.company?.name ? `${a.company.name} · ` : ''}{timeAgo(a.createdAt)}</p>
                  </div>
                  <Badge className={STATUS_STYLE[a.status]}>{a.status.toLowerCase()}</Badge>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
