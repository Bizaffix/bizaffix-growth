'use client';

import { Suspense, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import useSWR from 'swr';
import clsx from 'clsx';
import { Plug, Trash2 } from 'lucide-react';
import { api, fetcher } from '@/lib/api';
import type { Me } from '@/lib/types';
import { Button, Card, EmptyState, ErrorText, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { BarList, DailyLineChart } from '@/components/charts';

interface Connection { id: string; email: string; createdAt: string }
interface Site { id: string; name: string; ga4PropertyId: string | null; gscSiteUrl: string | null; connectionId: string; connection: { email: string } }
type Item = { name: string; value: number };
interface Report {
  ga4: null | {
    totals: { users: number; newUsers: number; sessions: number; pageViews: number; engagementRate: number; avgSessionDurationSec: number; bounceRate: number; conversions: number };
    realtimeActiveUsers: number | null;
    daily: { date: string; users: number; sessions: number }[];
    channels: Item[]; countries: Item[]; cities: Item[]; devices: Item[]; browsers: Item[]; operatingSystems: Item[];
    landingPages: Item[]; topPages: Item[]; newVsReturning: Item[]; actions: Item[];
  };
  searchConsole: null | {
    totals: { clicks: number; impressions: number; ctr: number; position: number };
    queries: { key: string; clicks: number; impressions: number; ctr: number; position: number }[];
    pages: { key: string; clicks: number; impressions: number }[];
  };
  errors: string[];
  fetchedAt: string;
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
/** Plain names for the events bizaffix.com sends (src/lib/analytics.ts in the website). */
const ACTION_LABELS: Record<string, string> = {
  generate_lead: 'Compass leads',
  contact_form_submit: 'Contact form messages',
  job_application_submit: 'Job applications',
  book_call_click: 'Book a call clicks',
  contact_cta_click: 'Homepage contact button clicks',
  contact_click: 'Email or phone clicks',
};
const dur = (s: number) => `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;

function AnalyticsView() {
  const params = useSearchParams();
  const { data: me } = useSWR<Me>('/auth/me', fetcher);
  const { data: status, mutate: refreshStatus } = useSWR<{ configured: boolean; connections: Connection[] }>('/integrations/google/status', fetcher);
  const { data: sites, mutate: refreshSites } = useSWR<Site[]>('/analytics/sites', fetcher);
  const [siteId, setSiteId] = useState<string>('');
  const [days, setDays] = useState(28);
  const [showAdd, setShowAdd] = useState(false);
  const [error, setError] = useState(params.get('error') ?? '');
  const isAdmin = me?.role === 'ADMIN';

  useEffect(() => {
    if (!siteId && sites?.length) setSiteId(sites[0].id);
  }, [sites, siteId]);

  const { data: report, error: reportError, isLoading } = useSWR<Report>(siteId ? `/analytics/sites/${siteId}/report?days=${days}` : null, fetcher);

  async function connect() {
    try {
      const { url } = await api<{ url: string }>('/integrations/google/auth-url');
      window.location.href = url;
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function disconnect(id: string) {
    if (!confirm('Disconnect this Google account? Its sites will be removed.')) return;
    await api(`/integrations/google/connections/${id}`, { method: 'DELETE' });
    refreshStatus();
    refreshSites();
    setSiteId('');
  }

  async function removeSite(id: string) {
    if (!confirm('Remove this site from analytics?')) return;
    await api(`/analytics/sites/${id}`, { method: 'DELETE' });
    setSiteId('');
    refreshSites();
  }

  const connections = status?.connections ?? [];
  const site = sites?.find((s) => s.id === siteId);
  const g = report?.ga4;

  return (
    <>
      <PageHeader
        title="Visitor Analytics"
        description="Traffic, visitor locations, devices and search performance from Google Analytics 4 and Search Console."
        actions={
          sites?.length ? (
            <>
              <Select value={siteId} onChange={(e) => setSiteId(e.target.value)} className="w-auto">
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
              <div className="flex rounded-lg border border-slate-200 bg-white p-0.5">
                {[7, 28, 90].map((d) => (
                  <button key={d} onClick={() => setDays(d)} className={clsx('rounded-md px-2.5 py-1.5 text-sm', days === d ? 'bg-slate-100 font-medium' : 'text-slate-500')}>{d}d</button>
                ))}
              </div>
            </>
          ) : undefined
        }
      />
      {params.get('connected') && <p className="mb-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">Google account connected. Now add a site below.</p>}
      <ErrorText>{error}</ErrorText>

      {status && !status.configured && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Google sign-in is not set up yet. Add <code className="font-mono">GOOGLE_OAUTH_CLIENT_ID</code>, <code className="font-mono">GOOGLE_OAUTH_CLIENT_SECRET</code> and <code className="font-mono">ENCRYPTION_KEY</code> to the API environment.
        </div>
      )}

      {sites && sites.length === 0 ? (
        <Card>
          <EmptyState
            title="No websites connected"
            description="Connect the Google account that has access to your GA4 property or Search Console, then choose the site."
            action={isAdmin && status?.configured ? (
              connections.length ? <Button onClick={() => setShowAdd(true)}>Add a site</Button> : <Button onClick={connect}><Plug size={16} /> Connect Google account</Button>
            ) : undefined}
          />
        </Card>
      ) : !report || isLoading ? (
        reportError ? <ErrorText>{reportError.message}</ErrorText> : <Spinner />
      ) : (
        <>
          {report.errors.length > 0 && <div className="mb-4"><ErrorText>{report.errors.join(' · ')}</ErrorText></div>}
          {g && (
            <>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                {[
                  { l: 'Visitors', v: g.totals.users.toLocaleString(), s: `${g.totals.newUsers.toLocaleString()} new` },
                  { l: 'Sessions', v: g.totals.sessions.toLocaleString(), s: `${g.totals.pageViews.toLocaleString()} page views` },
                  { l: 'Avg. session', v: dur(g.totals.avgSessionDurationSec), s: `Engagement ${pct(g.totals.engagementRate)} · bounce ${pct(g.totals.bounceRate)}` },
                  { l: 'Active right now', v: g.realtimeActiveUsers?.toLocaleString() ?? '—', s: `${g.totals.conversions.toLocaleString()} key events in period` },
                ].map((k) => (
                  <Card key={k.l} className="p-5">
                    <p className="text-sm text-slate-500">{k.l}</p>
                    <p className="mt-2 text-3xl font-semibold tabular-nums">{k.v}</p>
                    <p className="mt-1 text-xs text-slate-500">{k.s}</p>
                  </Card>
                ))}
              </div>
              <Card className="mt-6 p-5">
                <h2 className="mb-2 font-medium">Visitors per day</h2>
                <DailyLineChart data={g.daily.map((d) => ({ date: d.date, value: d.users, extra: d.sessions }))} label="Visitors" extra="Sessions" />
              </Card>
              {g.actions.length > 0 && (
                <Card className="mt-6 p-5">
                  <h2 className="mb-4 font-medium">Leads and actions <span className="text-xs font-normal text-slate-500">(times)</span></h2>
                  <BarList items={g.actions.map((a) => ({ name: ACTION_LABELS[a.name] ?? a.name, value: a.value }))} />
                </Card>
              )}
              <div className="mt-6 grid gap-6 lg:grid-cols-3">
                <Card className="p-5"><h2 className="mb-4 font-medium">Traffic sources</h2><BarList items={g.channels} /></Card>
                <Card className="p-5"><h2 className="mb-4 font-medium">Countries</h2><BarList items={g.countries} /></Card>
                <Card className="p-5"><h2 className="mb-4 font-medium">Cities</h2><BarList items={g.cities} /></Card>
                <Card className="p-5"><h2 className="mb-4 font-medium">Devices</h2><BarList items={g.devices} /></Card>
                <Card className="p-5"><h2 className="mb-4 font-medium">Browsers</h2><BarList items={g.browsers} /></Card>
                <Card className="p-5"><h2 className="mb-4 font-medium">New vs returning</h2><BarList items={g.newVsReturning} /></Card>
                <Card className="p-5 lg:col-span-2"><h2 className="mb-4 font-medium">Top landing pages <span className="text-xs font-normal text-slate-500">(sessions)</span></h2><BarList items={g.landingPages} /></Card>
                <Card className="p-5"><h2 className="mb-4 font-medium">Most viewed pages</h2><BarList items={g.topPages} /></Card>
              </div>
            </>
          )}
          {report.searchConsole && (
            <Card className="mt-6 overflow-x-auto">
              <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 border-b border-slate-100 px-5 py-4">
                <h2 className="mr-auto font-medium">Google Search</h2>
                <span className="text-sm text-slate-600">{report.searchConsole.totals.clicks.toLocaleString()} clicks</span>
                <span className="text-sm text-slate-600">{report.searchConsole.totals.impressions.toLocaleString()} impressions</span>
                <span className="text-sm text-slate-600">CTR {pct(report.searchConsole.totals.ctr)}</span>
                <span className="text-sm text-slate-600">Avg. position {report.searchConsole.totals.position.toFixed(1)}</span>
              </div>
              <table className="w-full min-w-[560px] text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr><th className="px-5 py-2 font-medium">Search query</th><th className="px-3 py-2 text-right font-medium">Clicks</th><th className="px-3 py-2 text-right font-medium">Impressions</th><th className="px-3 py-2 text-right font-medium">CTR</th><th className="px-5 py-2 text-right font-medium">Position</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.searchConsole.queries.map((q) => (
                    <tr key={q.key}><td className="px-5 py-2">{q.key}</td><td className="px-3 py-2 text-right tabular-nums">{q.clicks}</td><td className="px-3 py-2 text-right tabular-nums">{q.impressions}</td><td className="px-3 py-2 text-right tabular-nums">{pct(q.ctr)}</td><td className="px-5 py-2 text-right tabular-nums">{q.position.toFixed(1)}</td></tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
          <p className="mt-4 text-xs text-slate-400">
            Locations are approximate (Google Analytics, IP-based). Individual anonymous visitors are not identified. Data refreshed {new Date(report.fetchedAt).toLocaleTimeString()}.
          </p>
        </>
      )}

      {isAdmin && status?.configured && (
        <Card className="mt-8 p-5">
          <h2 className="font-medium">Connections</h2>
          <div className="mt-3 space-y-2 text-sm">
            {connections.map((c) => (
              <div key={c.id} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2">
                <span>{c.email}</span>
                <button onClick={() => disconnect(c.id)} className="text-xs text-rose-600">Disconnect</button>
              </div>
            ))}
            {sites?.map((s) => (
              <div key={s.id} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
                <span>{s.name} <span className="text-xs text-slate-500">{[s.ga4PropertyId && `GA4 ${s.ga4PropertyId}`, s.gscSiteUrl].filter(Boolean).join(' · ')}</span></span>
                <button onClick={() => removeSite(s.id)} aria-label={`Remove ${s.name}`} className="text-slate-400 hover:text-rose-600"><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
          <div className="mt-4 flex gap-2">
            <Button variant="secondary" onClick={connect}><Plug size={16} /> Connect {connections.length ? 'another' : 'a'} Google account</Button>
            {connections.length > 0 && <Button variant="secondary" onClick={() => setShowAdd(true)}>Add a site</Button>}
          </div>
          {site && <p className="mt-3 text-xs text-slate-500">Viewing {site.name} via {site.connection.email}</p>}
        </Card>
      )}

      {showAdd && (
        <AddSiteDialog
          connections={connections}
          onClose={() => setShowAdd(false)}
          onAdded={(id) => { setShowAdd(false); refreshSites(); setSiteId(id); }}
        />
      )}
    </>
  );
}

function AddSiteDialog({ connections, onClose, onAdded }: { connections: Connection[]; onClose: () => void; onAdded: (id: string) => void }) {
  const [connectionId, setConnectionId] = useState(connections[0]?.id ?? '');
  const { data: props, error: loadError } = useSWR<{ ga4Properties: { propertyId: string; name: string; account: string }[]; searchConsoleSites: { siteUrl: string }[]; errors: string[] }>(
    connectionId ? `/integrations/google/connections/${connectionId}/properties` : null,
    fetcher,
  );
  const [error, setError] = useState('');

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      const s = await api<{ id: string }>('/analytics/sites', {
        method: 'POST',
        json: { connectionId, name: f.name, ga4PropertyId: f.ga4PropertyId || undefined, gscSiteUrl: f.gscSiteUrl || undefined },
      });
      onAdded(s.id);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 p-4 sm:p-10" onClick={onClose}>
      <form onSubmit={submit} onClick={(e) => e.stopPropagation()} className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-6 shadow-xl">
        <h2 className="font-semibold">Add a website</h2>
        <Field label="Google account">
          <Select value={connectionId} onChange={(e) => setConnectionId(e.target.value)}>
            {connections.map((c) => <option key={c.id} value={c.id}>{c.email}</option>)}
          </Select>
        </Field>
        {!props ? (
          loadError ? <ErrorText>{loadError.message}</ErrorText> : <Spinner />
        ) : (
          <>
            <Field label="Display name"><Input name="name" required placeholder="bizaffix.com" /></Field>
            <Field label="GA4 property">
              <Select name="ga4PropertyId" defaultValue="">
                <option value="">None</option>
                {props.ga4Properties.map((p) => <option key={p.propertyId} value={p.propertyId}>{p.name} ({p.account})</option>)}
              </Select>
            </Field>
            <Field label="Search Console site">
              <Select name="gscSiteUrl" defaultValue="">
                <option value="">None</option>
                {props.searchConsoleSites.map((s) => <option key={s.siteUrl} value={s.siteUrl}>{s.siteUrl}</option>)}
              </Select>
            </Field>
            {props.errors.length > 0 && <ErrorText>{props.errors.join(' · ')}</ErrorText>}
          </>
        )}
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!props}>Add site</Button>
        </div>
      </form>
    </div>
  );
}

export default function AnalyticsPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <AnalyticsView />
    </Suspense>
  );
}
