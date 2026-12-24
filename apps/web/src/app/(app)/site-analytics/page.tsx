'use client';

import Link from 'next/link';
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { ChevronDown, ChevronRight, Download } from 'lucide-react';
import { ApiError, apiDownload, fetcher } from '@/lib/api';
import { Badge, Button, Card, EmptyState, ErrorText, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { BarList, DailyLineChart } from '@/components/charts';
import {
  ACTION_LABELS,
  cap,
  countryName,
  duration,
  ERROR_LABELS,
  pct,
  seconds,
  SOURCE_LABELS,
  sourceText,
  type Filters,
  type LiveReport,
  type SiteError,
  type SiteReport,
  type SiteSession,
  type SiteVisitor,
} from '@/lib/site-analytics';

const TABS = ['Visitors', 'Pages', 'Clicks', 'Sources', 'Locations', 'Devices', 'Conversions', 'Errors', 'Sessions'] as const;
type Tab = (typeof TABS)[number];

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysAgo = (n: number) => isoDay(new Date(Date.now() - n * 86_400_000));
const PRESETS = [
  { label: 'Today', days: 0 },
  { label: '7 days', days: 6 },
  { label: '28 days', days: 27 },
  { label: '90 days', days: 89 },
];

const time = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/* ---------------- Small building blocks ---------------- */

function Tile({ label, value, hint, live }: { label: string; value: string; hint?: string; live?: boolean }) {
  return (
    <Card className="p-4">
      <p className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-slate-500">
        {live && <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" aria-hidden />}
        {label}
      </p>
      <p className="mt-1.5 text-2xl font-semibold tabular-nums tracking-tight">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
    </Card>
  );
}

interface Column<T> {
  head: string;
  cell: (row: T) => ReactNode;
  right?: boolean;
  wide?: boolean;
}

function Table<T>({ rows, columns, empty, rowKey }: { rows: T[]; columns: Column<T>[]; empty: string; rowKey: (row: T, i: number) => string }) {
  if (!rows.length) return <p className="px-5 py-10 text-center text-sm text-slate-500">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
            {columns.map((c) => (
              <th key={c.head} scope="col" className={clsx('whitespace-nowrap px-5 py-2.5 font-medium', c.right && 'text-right')}>{c.head}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row, i) => (
            <tr key={rowKey(row, i)} className="hover:bg-slate-50">
              {columns.map((c) => (
                <td key={c.head} className={clsx('px-5 py-2.5 align-top', c.right && 'whitespace-nowrap text-right tabular-nums', c.wide && 'max-w-md break-words')}>{c.cell(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Panel({ title, note, onExport, children }: { title: string; note?: string; onExport?: () => void; children: ReactNode }) {
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
        <div>
          <h2 className="font-medium">{title}</h2>
          {note && <p className="mt-0.5 text-xs text-slate-500">{note}</p>}
        </div>
        {onExport && (
          <Button variant="secondary" onClick={onExport} className="px-2.5 py-1.5 text-xs">
            <Download size={14} /> Export CSV
          </Button>
        )}
      </div>
      {children}
    </Card>
  );
}

/* ---------------- Visitors: one row per person ---------------- */

const visitorKind = (v: { anonymous: boolean; isReturning: boolean }) =>
  v.anonymous ? { label: 'Anonymous', tone: 'bg-slate-100 text-slate-600' } : v.isReturning ? { label: 'Returning', tone: 'bg-sky-50 text-sky-700' } : { label: 'New', tone: 'bg-emerald-50 text-emerald-700' };

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words text-slate-800">{children}</dd>
    </div>
  );
}

const VISITOR_HEADS: { head: string; right?: boolean }[] = [
  { head: 'Visitor' },
  { head: 'Last seen' },
  { head: 'Location' },
  { head: 'Device' },
  { head: 'Came from' },
  { head: 'First page' },
  { head: 'Last page' },
  { head: 'Visits', right: true },
  { head: 'Page views', right: true },
  { head: 'Time on site', right: true },
  { head: 'Clicks', right: true },
  { head: 'Conversions', right: true },
  { head: 'Errors', right: true },
];

function VisitorsTable({ rows }: { rows: SiteVisitor[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!rows.length) return <p className="px-5 py-10 text-center text-sm text-slate-500">No visitors in this period.</p>;
  const num = 'whitespace-nowrap px-4 py-2.5 text-right align-top tabular-nums';
  const cell = 'px-4 py-2.5 align-top';
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
            {VISITOR_HEADS.map((c) => (
              <th key={c.head} scope="col" className={clsx('whitespace-nowrap px-4 py-2.5 font-medium', c.right && 'text-right')}>{c.head}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((v) => {
            const kind = visitorKind(v);
            const isOpen = open === v.id;
            return (
              <Fragment key={v.id}>
                <tr className={clsx('hover:bg-slate-50', isOpen && 'bg-slate-50')}>
                  <td className={clsx(cell, 'whitespace-nowrap')}>
                    <button onClick={() => setOpen(isOpen ? null : v.id)} aria-expanded={isOpen} className="flex items-center gap-1.5 font-medium text-slate-800 hover:text-brand-700">
                      {isOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                      <span className="font-mono text-xs">{v.id.slice(0, 8)}</span>
                      <Badge className={kind.tone}>{kind.label}</Badge>
                    </button>
                  </td>
                  <td className={clsx(cell, 'whitespace-nowrap text-slate-500')}>{time(v.lastSeenAt)}</td>
                  <td className={clsx(cell, 'whitespace-nowrap')}>{[v.city, countryName(v.country)].filter(Boolean).join(', ')}</td>
                  <td className={clsx(cell, 'whitespace-nowrap')}>
                    {cap(v.device)}
                    <span className="block text-xs text-slate-500">{[v.browser, v.os].filter(Boolean).join(' on ') || 'Unknown browser'}</span>
                  </td>
                  <td className={clsx(cell, 'max-w-56 break-words')}>{sourceText(v)}</td>
                  <td className={clsx(cell, 'max-w-48 break-words')}>{v.landingPath}</td>
                  <td className={clsx(cell, 'max-w-48 break-words')}>{v.exitPath}</td>
                  <td className={num}>{v.visits.toLocaleString()}</td>
                  <td className={num}>{v.pageviews.toLocaleString()}</td>
                  <td className={num}>{duration(v.durationMs)}</td>
                  <td className={num}>{v.clicks.toLocaleString()}</td>
                  <td className={clsx(num, v.conversions > 0 && 'font-medium text-emerald-700')}>{v.conversions.toLocaleString()}</td>
                  <td className={clsx(num, v.errors > 0 && 'font-medium text-rose-700')}>{v.errors.toLocaleString()}</td>
                </tr>
                {isOpen && (
                  <tr className="bg-slate-50">
                    <td colSpan={VISITOR_HEADS.length} className="px-5 pb-5 pt-1">
                      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                        <Fact label="First seen">{time(v.firstSeenAt)}</Fact>
                        <Fact label="Last seen">{time(v.lastSeenAt)}</Fact>
                        <Fact label="Location">{[v.city, countryName(v.country)].filter(Boolean).join(', ')}</Fact>
                        <Fact label="Device">{[cap(v.device), v.browser, v.os].filter(Boolean).join(', ')}</Fact>
                        <Fact label="Came from">{sourceText(v)}</Fact>
                        <Fact label="Campaign">{v.utmSource ? [v.utmSource, v.utmMedium, v.utmCampaign].filter(Boolean).join(' / ') : 'None'}</Fact>
                        <Fact label="Form submits">{v.formSubmits.toLocaleString()}</Fact>
                        <Fact label="Conversions">{v.conversionNames.length ? v.conversionNames.map((n) => ACTION_LABELS[n] ?? n).join(', ') : 'None'}</Fact>
                      </dl>
                      <div className="mt-4 grid gap-4 lg:grid-cols-3">
                        <div>
                          <h3 className="text-xs uppercase tracking-wide text-slate-500">Pages viewed ({v.pages.length})</h3>
                          <ul className="mt-1.5 space-y-1 text-sm text-slate-800">
                            {v.pages.slice(0, 30).map((p) => <li key={p} className="break-words">{p}</li>)}
                            {v.pages.length > 30 && <li className="text-slate-500">and {v.pages.length - 30} more</li>}
                            {!v.pages.length && <li className="text-slate-500">No page views recorded.</li>}
                          </ul>
                        </div>
                        <div className="lg:col-span-2">
                          <h3 className="text-xs uppercase tracking-wide text-slate-500">
                            Visits ({v.visits.toLocaleString()}{v.visits > v.sessions.length ? `, newest ${v.sessions.length} shown` : ''})
                          </h3>
                          <ul className="mt-1.5 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white text-sm">
                            {v.sessions.map((s) => (
                              <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2">
                                <Link href={`/site-analytics/sessions/${s.id}`} className="whitespace-nowrap font-medium text-brand-600 hover:text-brand-700">{time(s.startedAt)}</Link>
                                <span className="min-w-0 flex-1 break-words text-slate-800">{s.landingPath}{s.exitPath !== s.landingPath ? ` → ${s.exitPath}` : ''}</span>
                                <span className="whitespace-nowrap text-xs text-slate-500">{sourceText(s)} · {s.pageviewCount} {s.pageviewCount === 1 ? 'page' : 'pages'} · {duration(s.durationMs)}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Pager({ offset, total, onChange }: { offset: number; total: number; onChange: (offset: number) => void }) {
  if (total <= 50) return null;
  return (
    <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-sm text-slate-500">
      <span>{offset + 1}–{Math.min(offset + 50, total)} of {total.toLocaleString()}</span>
      <div className="flex gap-2">
        <Button variant="secondary" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - 50))}>Previous</Button>
        <Button variant="secondary" disabled={offset + 50 >= total} onClick={() => onChange(offset + 50)}>Next</Button>
      </div>
    </div>
  );
}

/* ---------------- Page ---------------- */

export default function SiteAnalyticsPage() {
  const [filters, setFilters] = useState<Filters>({ from: daysAgo(6), to: daysAgo(0), country: '', device: '', browser: '', path: '' });
  const [tab, setTab] = useState<Tab>('Visitors');
  const [offset, setOffset] = useState(0);
  const [exportError, setExportError] = useState('');

  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', []);
  const query = useMemo(() => {
    const q = new URLSearchParams({ tz });
    for (const [k, v] of Object.entries(filters)) if (v) q.set(k, v);
    return q.toString();
  }, [filters, tz]);

  const set = (patch: Partial<Filters>) => {
    setOffset(0);
    setFilters((f) => ({ ...f, ...patch }));
  };

  const { data: report, error, isLoading } = useSWR<SiteReport>(`/tracking/report?${query}`, fetcher, { keepPreviousData: true });
  const { data: live } = useSWR<LiveReport>(error ? null : '/tracking/live', fetcher, { refreshInterval: 15_000 });
  const { data: errors } = useSWR<{ total: number; items: SiteError[] }>(tab === 'Errors' ? `/tracking/errors?${query}` : null, fetcher);
  const { data: sessions } = useSWR<{ total: number; items: SiteSession[] }>(tab === 'Sessions' ? `/tracking/sessions?${query}&offset=${offset}` : null, fetcher, { keepPreviousData: true });

  const { data: visitors } = useSWR<{ total: number; items: SiteVisitor[] }>(tab === 'Visitors' ? `/tracking/visitors?${query}&offset=${offset}` : null, fetcher, { keepPreviousData: true });

  const exportCsv = (dataset: string) => () => {
    setExportError('');
    apiDownload(`/tracking/export.csv?${query}&dataset=${dataset}`, `website-${dataset}-${filters.from}-to-${filters.to}.csv`).catch((e: Error) => setExportError(e.message));
  };

  if (error instanceof ApiError && error.status === 403) {
    return (
      <>
        <PageHeader title="Site Analytics" />
        <Card><EmptyState title="Only admins can see Site Analytics" description="Ask an admin of your organization for access." /></Card>
      </>
    );
  }

  const t = report?.totals;
  const filtered = !!(filters.country || filters.device || filters.browser || filters.path);
  const activePreset = PRESETS.find((p) => filters.to === daysAgo(0) && filters.from === daysAgo(p.days));

  return (
    <>
      <PageHeader title="Site Analytics" description="Every visit to your website, recorded by the site itself: pages, clicks, sources, errors and conversions." />
      <ErrorText>{error ? (error as Error).message : exportError}</ErrorText>

      {/* Filters */}
      <Card className="mb-4 flex flex-wrap items-end gap-3 p-4">
        <div className="flex rounded-lg border border-slate-200 bg-white p-0.5">
          {PRESETS.map((p) => (
            <button key={p.label} onClick={() => set({ from: daysAgo(p.days), to: daysAgo(0) })} className={clsx('rounded-md px-2.5 py-1.5 text-sm', activePreset === p ? 'bg-slate-100 font-medium' : 'text-slate-500 hover:text-slate-800')}>
              {p.label}
            </button>
          ))}
        </div>
        <label className="text-xs text-slate-500">From<Input type="date" value={filters.from} max={filters.to} onChange={(e) => e.target.value && set({ from: e.target.value })} className="mt-1 w-auto" /></label>
        <label className="text-xs text-slate-500">To<Input type="date" value={filters.to} min={filters.from} max={daysAgo(0)} onChange={(e) => e.target.value && set({ to: e.target.value })} className="mt-1 w-auto" /></label>
        <label className="text-xs text-slate-500">Country
          <Select value={filters.country} onChange={(e) => set({ country: e.target.value })} className="mt-1 w-auto">
            <option value="">All countries</option>
            {report?.options.countries.map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
          </Select>
        </label>
        <label className="text-xs text-slate-500">Device
          <Select value={filters.device} onChange={(e) => set({ device: e.target.value })} className="mt-1 w-auto">
            <option value="">All devices</option>
            <option value="desktop">Desktop</option>
            <option value="mobile">Mobile</option>
            <option value="tablet">Tablet</option>
          </Select>
        </label>
        <label className="text-xs text-slate-500">Browser
          <Select value={filters.browser} onChange={(e) => set({ browser: e.target.value })} className="mt-1 w-auto">
            <option value="">All browsers</option>
            {report?.options.browsers.map((b) => <option key={b} value={b}>{b}</option>)}
          </Select>
        </label>
        <label className="text-xs text-slate-500">Page
          <Select value={filters.path} onChange={(e) => set({ path: e.target.value })} className="mt-1 w-auto max-w-56">
            <option value="">All pages</option>
            {report?.options.paths.map((p) => <option key={p} value={p}>{p}</option>)}
          </Select>
        </label>
        {filtered && <Button variant="ghost" onClick={() => set({ country: '', device: '', browser: '', path: '' })}>Clear filters</Button>}
        {isLoading && <Spinner />}
      </Card>

      {!report ? (
        !error && <div className="flex justify-center py-20"><Spinner /></div>
      ) : (
        <>
          {/* Totals */}
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
            <Tile live label="On the site now" value={(live?.count ?? 0).toLocaleString()} hint="Active in the last 5 minutes" />
            <Tile label="Visitors" value={t!.visitors.toLocaleString()} hint={`${t!.newVisitors.toLocaleString()} new, ${t!.returningVisitors.toLocaleString()} returning`} />
            <Tile label="Sessions" value={t!.sessions.toLocaleString()} />
            <Tile label="Page views" value={t!.pageviews.toLocaleString()} hint={t!.sessions ? `${(t!.pageviews / t!.sessions).toFixed(1)} per session` : undefined} />
            <Tile label="Bounce rate" value={pct(t!.bounceRate)} hint="Left after one page" />
            <Tile label="Avg. session" value={duration(t!.avgDurationMs)} />
          </div>

          {t!.sessions === 0 && !filtered && (
            <Card className="mb-4">
              <EmptyState
                title="No visits recorded in this period"
                description="If the website is not connected yet: create an API key under Integrations, then set GROWTH_API_URL and GROWTH_TRACK_KEY on the website and restart it."
                action={<Link href="/settings/integrations" className="text-sm font-medium text-brand-600 hover:text-brand-700">Open Integrations</Link>}
              />
            </Card>
          )}

          <div className="mb-4 grid gap-4 xl:grid-cols-3">
            <Card className="p-5 xl:col-span-2">
              <h2 className="mb-3 font-medium">Visitors per day</h2>
              <DailyLineChart data={report.daily.map((d) => ({ date: d.date, value: d.visitors, extra: d.pageviews }))} label="Visitors" extra="Page views" />
            </Card>
            <Card className="p-5">
              <h2 className="mb-3 font-medium">On the site now</h2>
              {live?.sessions.length ? (
                <ul className="divide-y divide-slate-100 text-sm">
                  {live.sessions.slice(0, 8).map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                      <Link href={`/site-analytics/sessions/${s.id}`} className="min-w-0 truncate font-medium text-slate-800 hover:text-brand-700">{s.exitPath}</Link>
                      <span className="shrink-0 text-xs text-slate-500">{[s.city, countryName(s.country)].filter(Boolean).join(', ')} · {cap(s.device)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-10 text-center text-sm text-slate-500">Nobody is on the site right now.</p>
              )}
            </Card>
          </div>

          {/* Tabs */}
          <div role="tablist" aria-label="Reports" className="mb-3 flex gap-1 overflow-x-auto border-b border-slate-200">
            {TABS.map((name) => (
              <button
                key={name}
                role="tab"
                aria-selected={tab === name}
                onClick={() => { setOffset(0); setTab(name); }}
                className={clsx('-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm', tab === name ? 'border-brand-600 font-medium text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800')}
              >
                {name}
              </button>
            ))}
          </div>

          {tab === 'Visitors' && (
            <Panel
              title="Visitors"
              note={visitors ? `${visitors.total.toLocaleString()} in this period, most recent first. Open a row for the pages they viewed and each of their visits.` : undefined}
              onExport={exportCsv('visitors')}
            >
              {!visitors ? (
                <div className="flex justify-center py-10"><Spinner /></div>
              ) : (
                <>
                  <VisitorsTable rows={visitors.items} />
                  <Pager offset={offset} total={visitors.total} onChange={setOffset} />
                </>
              )}
            </Panel>
          )}

          {tab === 'Pages' && (
            <Panel title="Pages" note="Entries: visits that started on the page. Exits: visits that ended on it." onExport={exportCsv('pages')}>
              <Table
                rows={report.pages}
                rowKey={(r) => r.path}
                empty="No page views in this period."
                columns={[
                  { head: 'Page', wide: true, cell: (r) => <button onClick={() => set({ path: r.path })} className="text-left font-medium text-slate-800 hover:text-brand-700" title="Filter by this page">{r.path}</button> },
                  { head: 'Views', right: true, cell: (r) => r.views.toLocaleString() },
                  { head: 'Entries', right: true, cell: (r) => r.entries.toLocaleString() },
                  { head: 'Exits', right: true, cell: (r) => r.exits.toLocaleString() },
                  { head: 'Avg. time', right: true, cell: (r) => duration(r.avgTimeMs) },
                  { head: 'Avg. scroll', right: true, cell: (r) => (r.avgScroll == null ? '–' : `${Math.round(r.avgScroll)}%`) },
                  { head: 'Load time', right: true, cell: (r) => seconds(r.avgLoadMs) },
                  { head: 'Main content', right: true, cell: (r) => seconds(r.avgLcpMs) },
                ]}
              />
            </Panel>
          )}

          {tab === 'Clicks' && (
            <Panel title="Most clicked buttons and links" onExport={exportCsv('clicks')}>
              <Table
                rows={report.clicks}
                rowKey={(r, i) => `${r.label}|${r.href}|${i}`}
                empty="No clicks in this period."
                columns={[
                  { head: 'Button or link', wide: true, cell: (r) => <span className="font-medium text-slate-800">{r.label}</span> },
                  { head: 'Goes to', wide: true, cell: (r) => <span className="text-slate-500">{r.href ?? '–'}</span> },
                  { head: 'Clicks', right: true, cell: (r) => r.clicks.toLocaleString() },
                  { head: 'Sessions', right: true, cell: (r) => r.sessions.toLocaleString() },
                ]}
              />
            </Panel>
          )}

          {tab === 'Sources' && (
            <div className="grid gap-4 xl:grid-cols-3">
              <Card className="p-5">
                <h2 className="mb-3 font-medium">Where visits came from</h2>
                <BarList
                  items={Object.entries(report.sources.reduce<Record<string, number>>((acc, s) => ({ ...acc, [s.source]: (acc[s.source] ?? 0) + s.sessions }), {}))
                    .map(([name, value]) => ({ name: SOURCE_LABELS[name] ?? name, value }))
                    .sort((a, b) => b.value - a.value)}
                />
              </Card>
              <div className="space-y-4 xl:col-span-2">
                <Panel title="Sources in detail" onExport={exportCsv('sources')}>
                  <Table
                    rows={report.sources}
                    rowKey={(r, i) => `${r.source}|${r.referrer}|${i}`}
                    empty="No visits in this period."
                    columns={[
                      { head: 'Source', cell: (r) => <span className="font-medium text-slate-800">{SOURCE_LABELS[r.source] ?? r.source}</span> },
                      { head: 'Website', wide: true, cell: (r) => <span className="text-slate-500">{r.referrer ?? '–'}</span> },
                      { head: 'Sessions', right: true, cell: (r) => r.sessions.toLocaleString() },
                      { head: 'Bounce rate', right: true, cell: (r) => pct(r.sessions ? r.bounces / r.sessions : 0) },
                    ]}
                  />
                </Panel>
                <Panel title="Campaigns" note="Visits from links tagged with utm_source, utm_medium and utm_campaign." onExport={exportCsv('campaigns')}>
                  <Table
                    rows={report.campaigns}
                    rowKey={(r, i) => `${r.source}|${r.medium}|${r.campaign}|${i}`}
                    empty="No campaign visits in this period."
                    columns={[
                      { head: 'Source', cell: (r) => <span className="font-medium text-slate-800">{r.source}</span> },
                      { head: 'Medium', cell: (r) => r.medium ?? '–' },
                      { head: 'Campaign', wide: true, cell: (r) => r.campaign ?? '–' },
                      { head: 'Sessions', right: true, cell: (r) => r.sessions.toLocaleString() },
                      { head: 'Bounce rate', right: true, cell: (r) => pct(r.sessions ? r.bounces / r.sessions : 0) },
                    ]}
                  />
                </Panel>
              </div>
            </div>
          )}

          {tab === 'Locations' && (
            <div className="grid gap-4 xl:grid-cols-2">
              <Panel title="Countries" note="Approximate, from the visitor's IP address." onExport={exportCsv('countries')}>
                <div className="p-5"><BarList items={report.countries.slice(0, 15).map((c) => ({ name: countryName(c.name), value: c.visitors }))} /></div>
              </Panel>
              <Panel title="Cities" onExport={exportCsv('cities')}>
                <Table
                  rows={report.cities.slice(0, 25)}
                  rowKey={(r, i) => `${r.country}|${r.city}|${i}`}
                  empty="No visits in this period."
                  columns={[
                    { head: 'City', cell: (r) => <span className="font-medium text-slate-800">{r.city ?? 'Unknown'}</span> },
                    { head: 'Country', cell: (r) => countryName(r.country) },
                    { head: 'Visitors', right: true, cell: (r) => r.visitors.toLocaleString() },
                    { head: 'Sessions', right: true, cell: (r) => r.sessions.toLocaleString() },
                  ]}
                />
              </Panel>
            </div>
          )}

          {tab === 'Devices' && (
            <div className="grid gap-4 lg:grid-cols-3">
              <Panel title="Device type" onExport={exportCsv('devices')}><div className="p-5"><BarList items={report.devices.map((d) => ({ name: cap(d.name), value: d.visitors }))} /></div></Panel>
              <Panel title="Browser" onExport={exportCsv('browsers')}><div className="p-5"><BarList items={report.browsers.map((d) => ({ name: d.name ?? 'Unknown', value: d.visitors }))} /></div></Panel>
              <Panel title="Operating system" onExport={exportCsv('systems')}><div className="p-5"><BarList items={report.systems.map((d) => ({ name: d.name ?? 'Unknown', value: d.visitors }))} /></div></Panel>
            </div>
          )}

          {tab === 'Conversions' && (
            <Panel title="Conversions and form submits" note="Form submits count each press of a form's submit button, including ones the form rejected." onExport={exportCsv('conversions')}>
              <Table
                rows={report.conversions}
                rowKey={(r) => `${r.type}|${r.name}`}
                empty="No conversions in this period."
                columns={[
                  { head: 'Action', wide: true, cell: (r) => <span className="font-medium text-slate-800">{r.type === 'conversion' ? (ACTION_LABELS[r.name] ?? r.name) : `Form "${r.name}"`}</span> },
                  { head: 'Kind', cell: (r) => <Badge className={r.type === 'conversion' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}>{r.type === 'conversion' ? 'Conversion' : 'Form submit'}</Badge> },
                  { head: 'Count', right: true, cell: (r) => r.count.toLocaleString() },
                  { head: 'Sessions', right: true, cell: (r) => r.sessions.toLocaleString() },
                  { head: 'Share of sessions', right: true, cell: (r) => pct(t!.sessions ? r.sessions / t!.sessions : 0) },
                ]}
              />
            </Panel>
          )}

          {tab === 'Errors' && (
            <Panel title="Errors" note={errors ? `${errors.total.toLocaleString()} in this period${errors.total > errors.items.length ? `, newest ${errors.items.length} shown` : ''}` : undefined} onExport={exportCsv('errors')}>
              {!errors ? (
                <div className="flex justify-center py-10"><Spinner /></div>
              ) : (
                <Table
                  rows={errors.items}
                  rowKey={(r) => r.id}
                  empty="No errors in this period."
                  columns={[
                    { head: 'Time', cell: (r) => <span className="whitespace-nowrap text-slate-500">{time(r.time)}</span> },
                    { head: 'Type', cell: (r) => <Badge className={r.type === 'js_error' ? 'bg-rose-50 text-rose-700' : r.type === 'api_error' ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-700'}>{ERROR_LABELS[r.type]}</Badge> },
                    { head: 'What happened', wide: true, cell: (r) => (
                      <>
                        <span className="font-medium text-slate-800">{r.message}</span>
                        {r.source && <span className="block text-xs text-slate-500">{r.source}{r.line ? `, line ${r.line}` : ''}</span>}
                      </>
                    ) },
                    { head: 'Page', wide: true, cell: (r) => r.page },
                    { head: 'Browser', cell: (r) => <span className="whitespace-nowrap">{[r.browser, r.os].filter(Boolean).join(' on ') || 'Unknown'}</span> },
                    { head: 'Device', cell: (r) => cap(r.device) },
                    { head: 'Visit', cell: (r) => <Link href={`/site-analytics/sessions/${r.sessionId}`} className="whitespace-nowrap font-medium text-brand-600 hover:text-brand-700">Open</Link> },
                  ]}
                />
              )}
            </Panel>
          )}

          {tab === 'Sessions' && (
            <Panel title="Sessions" note={sessions ? `${sessions.total.toLocaleString()} in this period` : undefined} onExport={exportCsv('sessions')}>
              {!sessions ? (
                <div className="flex justify-center py-10"><Spinner /></div>
              ) : (
                <>
                  <Table
                    rows={sessions.items}
                    rowKey={(r) => r.id}
                    empty="No visits in this period."
                    columns={[
                      { head: 'Started', cell: (r) => <Link href={`/site-analytics/sessions/${r.id}`} className="whitespace-nowrap font-medium text-brand-600 hover:text-brand-700">{time(r.startedAt)}</Link> },
                      { head: 'Visitor', cell: (r) => <Badge className={r.anonymous ? 'bg-slate-100 text-slate-600' : r.isReturning ? 'bg-sky-50 text-sky-700' : 'bg-emerald-50 text-emerald-700'}>{r.anonymous ? 'Anonymous' : r.isReturning ? 'Returning' : 'New'}</Badge> },
                      { head: 'Location', cell: (r) => [r.city, countryName(r.country)].filter(Boolean).join(', ') },
                      { head: 'Device', cell: (r) => <span className="whitespace-nowrap">{cap(r.device)}{r.browser ? `, ${r.browser}` : ''}</span> },
                      { head: 'Source', wide: true, cell: (r) => sourceText(r) },
                      { head: 'Landing page', wide: true, cell: (r) => r.landingPath },
                      { head: 'Exit page', wide: true, cell: (r) => r.exitPath },
                      { head: 'Pages', right: true, cell: (r) => r.pageviewCount },
                      { head: 'Duration', right: true, cell: (r) => duration(r.durationMs) },
                    ]}
                  />
                  <Pager offset={offset} total={sessions.total} onChange={setOffset} />
                </>
              )}
            </Panel>
          )}

          <p className="mt-6 text-xs text-slate-400">
            Times are shown in your time zone ({tz}). Visitors who have not accepted cookies are counted anonymously for one day. Location data by{' '}
            <a href="https://db-ip.com" target="_blank" rel="noopener noreferrer" className="underline hover:text-slate-600">DB-IP</a>. Raw events:{' '}
            <button onClick={exportCsv('events')} className="underline hover:text-slate-600">export CSV</button>.
          </p>
        </>
      )}
    </>
  );
}
