'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import useSWR from 'swr';
import clsx from 'clsx';
import { ArrowLeft } from 'lucide-react';
import { ApiError, fetcher } from '@/lib/api';
import { Badge, Card, EmptyState, PageHeader, Spinner } from '@/components/ui';
import { cap, countryName, describeEvent, duration, sourceText, type SiteEvent, type SiteSession } from '@/lib/site-analytics';

type Detail = SiteSession & { events: SiteEvent[]; visits: number };

const TONE = {
  page: 'bg-brand-600',
  action: 'bg-slate-400',
  goal: 'bg-emerald-500',
  error: 'bg-rose-500',
  quiet: 'bg-slate-200',
} as const;

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-1 break-words text-sm text-slate-900">{children}</dd>
    </div>
  );
}

export default function SessionPage() {
  const { id } = useParams<{ id: string }>();
  const { data: s, error } = useSWR<Detail>(`/tracking/sessions/${id}`, fetcher);

  const back = (
    <Link href="/site-analytics" className="mb-4 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900">
      <ArrowLeft size={15} /> Site Analytics
    </Link>
  );

  if (error) {
    const status = error instanceof ApiError ? error.status : 0;
    return (
      <>
        {back}
        <Card>
          <EmptyState
            title={status === 403 ? 'Only admins can see Site Analytics' : status === 404 ? 'Session not found' : 'Could not load this session'}
            description={status === 404 ? 'It may be older than 13 months and already deleted.' : status === 403 ? undefined : (error as Error).message}
          />
        </Card>
      </>
    );
  }
  if (!s) return <div className="flex justify-center py-20"><Spinner /></div>;

  const start = new Date(s.startedAt).getTime();
  const campaign = [s.utmSource, s.utmMedium, s.utmCampaign, s.utmTerm, s.utmContent].filter(Boolean).join(' / ');
  const pages = s.events.filter((e) => e.type === 'pageview').map((e) => e.path);

  return (
    <>
      {back}
      <PageHeader
        title={`Visit on ${new Date(s.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`}
        description={`${s.pageviewCount} ${s.pageviewCount === 1 ? 'page' : 'pages'} in ${duration(s.durationMs)}`}
        actions={<Badge className={s.anonymous ? 'bg-slate-100 text-slate-600' : s.isReturning ? 'bg-sky-50 text-sky-700' : 'bg-emerald-50 text-emerald-700'}>{s.anonymous ? 'Anonymous visitor' : s.isReturning ? `Returning visitor, ${s.visits} visits` : 'New visitor'}</Badge>}
      />

      <Card className="mb-4 p-5">
        <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
          <Fact label="Location">{[s.city, countryName(s.country)].filter(Boolean).join(', ')}</Fact>
          <Fact label="Device">{[cap(s.device), s.browser, s.os].filter(Boolean).join(' · ')}</Fact>
          <Fact label="Came from">{sourceText(s)}</Fact>
          <Fact label="Campaign">{campaign || 'None'}</Fact>
          <Fact label="Landing page">{s.landingPath}</Fact>
          <Fact label="Exit page">{s.exitPath}</Fact>
          <Fact label="Pages viewed">{s.pageviewCount}</Fact>
          <Fact label="Time on site">{duration(s.durationMs)}</Fact>
        </dl>
        {pages.length > 1 && (
          <p className="mt-5 border-t border-slate-100 pt-4 text-sm text-slate-600">
            <span className="font-medium text-slate-900">Path: </span>
            {pages.join('  →  ')}
          </p>
        )}
      </Card>

      <Card className="p-5">
        <h2 className="mb-4 font-medium">Journey</h2>
        {s.events.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500">No events were recorded for this visit.</p>
        ) : (
          <ol className="relative ml-1.5 border-l border-slate-200">
            {s.events.map((e) => {
              const d = describeEvent(e);
              const at = new Date(e.ts).getTime();
              return (
                <li key={e.id} className="relative pb-4 pl-6 last:pb-0">
                  <span className={clsx('absolute -left-[5px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-white', TONE[d.tone])} aria-hidden />
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                    <p className={clsx('min-w-0 break-words text-sm', d.tone === 'quiet' ? 'text-slate-500' : 'font-medium text-slate-900', d.tone === 'error' && 'text-rose-700')}>{d.title}</p>
                    <p className="shrink-0 text-xs tabular-nums text-slate-400" title={new Date(e.ts).toLocaleString()}>
                      +{duration(Math.max(0, at - start))} · {new Date(e.ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </p>
                  </div>
                  {d.detail && <p className="mt-0.5 break-words text-xs text-slate-500">{d.detail}</p>}
                  {e.type === 'js_error' && typeof e.data?.stack === 'string' && (
                    <pre className="mt-1.5 overflow-x-auto rounded-lg bg-slate-50 p-2.5 text-[11px] leading-relaxed text-slate-600">{e.data.stack}</pre>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </Card>
    </>
  );
}
