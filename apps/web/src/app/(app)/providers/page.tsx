'use client';

import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import useSWR from 'swr';
import { Download, ExternalLink, List, Map as MapIcon, RefreshCw, Search } from 'lucide-react';
import { US_STATES } from '@bizaffix/shared';
import { api, apiDownload, fetcher } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { Badge, Button, Card, EmptyState, ErrorText, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import type { MapPoint } from './provider-map';

const ProviderMap = dynamic(() => import('./provider-map'), { ssr: false, loading: () => <div className="p-6"><Spinner /></div> });

interface Provider {
  npi: string;
  entityType: number;
  name: string;
  taxonomyLabel: string | null;
  taxonomyGroup: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  phone: string | null;
  enumeratedAt: string;
  officialName: string | null;
  officialTitle: string | null;
  otherLocations: unknown[] | null;
  inCrm: boolean;
  leadId: string | null;
}
interface Page { items: Provider[]; total: number; page: number; pageSize: number }
interface Status {
  lastRun: { fileName: string; status: string; newProviders: number; finishedAt: string | null; startedAt: string; error: string | null } | null;
  total: number;
  newThisWeek: number;
  geocodePending: number;
}
interface MapData { points: MapPoint[]; total: number; mapped: number; pending: number; limit: number }
interface SpecialtyGroup { group: string; specialties: string[] }

interface Filters {
  registeredWithinDays: string;
  group: string;
  specialty: string;
  entityType: string;
  state: string;
  city: string;
  q: string;
  notInCrm: boolean;
}
const EMPTY: Filters = { registeredWithinDays: '30', group: '', specialty: '', entityType: '', state: '', city: '', q: '', notInCrm: false };
const PERIODS = [
  ['7', 'Last 7 days'],
  ['30', 'Last 30 days'],
  ['90', 'Last 90 days'],
  ['365', 'Last 12 months'],
  ['', 'Any time'],
] as const;
const PAGE_SIZE = 50;
const MAX_IMPORT = 100;

function query(f: Filters) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) {
    if (k === 'notInCrm') {
      if (v) p.set(k, 'true');
    } else if (v) p.set(k, String(v).trim());
  }
  return p;
}

export default function ProvidersPage() {
  const [filters, setFilters] = useState<Filters>(EMPTY);
  // Text fields apply after a short pause so every keystroke doesn't hit the API.
  const [typed, setTyped] = useState({ city: '', q: '' });
  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.city === typed.city && f.q === typed.q ? f : { ...f, ...typed })), 400);
    return () => clearTimeout(t);
  }, [typed]);

  const [page, setPage] = useState(1);
  const [view, setView] = useState<'list' | 'map'>('list');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<'import' | 'export' | 'registry' | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [zip, setZip] = useState('');

  const qs = useMemo(() => query(filters).toString(), [filters]);
  // New filters start a new selection, so actions never touch rows the user can no longer see.
  useEffect(() => {
    setPage(1);
    setSelected(new Set());
  }, [qs]);

  const { data: status, mutate: refreshStatus } = useSWR<Status>('/npi/status', fetcher, { refreshInterval: 60_000 });
  const { data: groups } = useSWR<SpecialtyGroup[]>('/npi/taxonomies', fetcher, { revalidateOnFocus: false });
  const { data, error: listError, isLoading, mutate } = useSWR<Page>(`/npi/providers?${qs}&page=${page}&pageSize=${PAGE_SIZE}`, fetcher, { keepPreviousData: true });
  const { data: mapData, mutate: refreshMap } = useSWR<MapData>(view === 'map' ? `/npi/providers/map?${qs}` : null, fetcher, { keepPreviousData: true });

  const specialties = useMemo(() => {
    const list = filters.group ? groups?.filter((g) => g.group === filters.group) : groups;
    return [...new Set(list?.flatMap((g) => g.specialties) ?? [])].sort((a, b) => a.localeCompare(b));
  }, [groups, filters.group]);

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setFilters((f) => ({ ...f, [k]: v, ...(k === 'group' ? { specialty: '' } : {}) }));
  const toggle = (npi: string) => setSelected((s) => { const n = new Set(s); if (n.has(npi)) n.delete(npi); else n.add(npi); return n; });
  const pageNew = data?.items.filter((p) => !p.inCrm) ?? [];
  const allPageSelected = pageNew.length > 0 && pageNew.every((p) => selected.has(p.npi));

  async function importSelected() {
    const npis = [...selected].slice(0, MAX_IMPORT);
    setBusy('import');
    setError('');
    setMessage('');
    try {
      const r = await api<{ imported: number; results: { npi: string; error?: string }[] }>('/npi/providers/import', { method: 'POST', json: { npis } });
      const skipped = r.results.filter((x) => x.error).length;
      setMessage(`${r.imported} provider(s) added to the CRM${skipped ? `, ${skipped} skipped (already in the CRM)` : ''}. The AI agents are scoring them now.${selected.size > MAX_IMPORT ? ` Up to ${MAX_IMPORT} are added at a time; the rest are still selected.` : ''}`);
      setSelected((s) => new Set([...s].filter((n) => !npis.includes(n))));
      await Promise.all([mutate(), view === 'map' ? refreshMap() : null]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function exportCsv(onlySelected: boolean) {
    setBusy('export');
    setError('');
    try {
      // A selection goes in a POST body: thousands of NPIs do not fit in a URL.
      const res = onlySelected
        ? await apiDownload('/npi/providers/export', 'npi-providers.csv', { npis: [...selected] })
        : await apiDownload(`/npi/providers/export?${query(filters)}`, 'npi-providers.csv');
      if (res.headers.get('x-export-truncated') === 'true') setMessage(`Exported the newest ${res.headers.get('x-export-count')} providers (the export limit). Narrow the filters to export the rest.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function searchRegistry(e: FormEvent) {
    e.preventDefault();
    setBusy('registry');
    setError('');
    setMessage('');
    try {
      const r = await api<{ found: number; added: number; capped: boolean }>('/npi/registry-search', {
        method: 'POST',
        json: {
          specialty: filters.specialty || undefined,
          state: filters.state || undefined,
          city: filters.city || undefined,
          postalCode: zip || undefined,
          entityType: filters.entityType ? Number(filters.entityType) : undefined,
          name: filters.q && !/^\d{10}$/.test(filters.q) ? filters.q : undefined,
        },
      });
      setMessage(
        `NPI Registry: ${r.found} providers found, ${r.added} new to this list.` +
          (r.capped ? ' The registry returns at most 1,200 per search, so some may have been left out. Add a city or ZIP code to be sure you have them all.' : '') +
          ' Showing all registration dates.',
      );
      setFilters((f) => ({ ...f, registeredWithinDays: '' }));
      await Promise.all([mutate(), refreshStatus(), view === 'map' ? refreshMap() : null]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const lastRun = status?.lastRun;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <>
      <PageHeader
        title="US Healthcare Providers"
        description="Newly registered physicians, specialists and medical organizations from the free NPI Registry (CMS NPPES), across every US state."
      />

      <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-1 rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">
        <span className="inline-flex items-center gap-1.5"><RefreshCw size={14} className="text-slate-400" /> Updated automatically every week from CMS.</span>
        {status && (
          <>
            <span><strong className="text-slate-900">{status.newThisWeek.toLocaleString()}</strong> registered in the last 7 days</span>
            <span>{status.total.toLocaleString()} providers on file</span>
            {lastRun && (
              <span className={lastRun.status === 'failed' ? 'text-rose-600' : ''}>
                Last weekly import: {lastRun.status === 'running' ? 'running now…' : lastRun.status === 'failed' ? `failed (${lastRun.error ?? 'unknown error'}), will retry` : `${timeAgo(lastRun.finishedAt ?? lastRun.startedAt)}, ${lastRun.newProviders.toLocaleString()} new`}
              </span>
            )}
            {!lastRun && <span>The first weekly import starts a minute after the API starts.</span>}
            {status.geocodePending > 0 && <span className="text-slate-400">{status.geocodePending.toLocaleString()} addresses still being placed on the map</span>}
          </>
        )}
      </div>

      <Card className="p-5">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Registered">
            <Select value={filters.registeredWithinDays} onChange={(e) => set('registeredWithinDays', e.target.value)}>
              {PERIODS.map(([v, l]) => <option key={l} value={v}>{l}</option>)}
            </Select>
          </Field>
          <Field label="Provider category">
            <Select value={filters.group} onChange={(e) => set('group', e.target.value)}>
              <option value="">All categories</option>
              {groups?.map((g) => <option key={g.group} value={g.group}>{g.group}</option>)}
            </Select>
          </Field>
          <Field label="Specialty">
            <Select value={filters.specialty} onChange={(e) => set('specialty', e.target.value)}>
              <option value="">All specialties</option>
              {specialties.map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label="Type">
            <Select value={filters.entityType} onChange={(e) => set('entityType', e.target.value)}>
              <option value="">Individuals and organizations</option>
              <option value="1">Individual providers</option>
              <option value="2">Organizations (practices, clinics, hospitals)</option>
            </Select>
          </Field>
          <Field label="State">
            <Select value={filters.state} onChange={(e) => set('state', e.target.value)}>
              <option value="">All states</option>
              {US_STATES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
            </Select>
          </Field>
          <Field label="City"><Input value={typed.city} onChange={(e) => setTyped((t) => ({ ...t, city: e.target.value }))} placeholder="Any city" /></Field>
          <Field label="Name or NPI"><Input value={typed.q} onChange={(e) => setTyped((t) => ({ ...t, q: e.target.value }))} placeholder="Smile Dental, 1234567890…" /></Field>
          <div className="flex items-end gap-3 pb-2">
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" className="rounded" checked={filters.notInCrm} onChange={(e) => set('notInCrm', e.target.checked)} /> Hide providers already in the CRM
            </label>
          </div>
        </div>
        <div className="mt-3 flex justify-end">
          <button className="text-xs text-slate-500 hover:text-slate-700" onClick={() => { setFilters(EMPTY); setTyped({ city: '', q: '' }); setZip(''); }}>Reset filters</button>
        </div>

        <form onSubmit={searchRegistry} className="mt-4 flex flex-wrap items-end gap-3 border-t border-slate-100 pt-4">
          <div className="mr-auto max-w-xl text-sm text-slate-600">
            <p className="font-medium text-slate-800">Looking for older providers?</p>
            <p className="text-xs text-slate-500">
              The weekly feed collects new registrations week by week, starting from the first import after setup. For anything
              older, search the live NPI Registry with the specialty, state, city, type and name above (state alone is not enough),
              optionally narrowed by ZIP code.
            </p>
          </div>
          <Field label="ZIP (optional)"><Input value={zip} onChange={(e) => setZip(e.target.value.replace(/\D/g, '').slice(0, 5))} placeholder="941" className="w-28" inputMode="numeric" /></Field>
          <Button type="submit" variant="secondary" disabled={busy !== null}><Search size={16} /> {busy === 'registry' ? 'Searching the registry…' : 'Search NPI Registry'}</Button>
        </form>
        <div className="mt-3"><ErrorText>{error || (listError as Error | undefined)?.message || ''}</ErrorText></div>
      </Card>

      <Card className="mt-6 overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-5 py-4">
          <h2 className="mr-auto font-medium">
            {data ? `${data.total.toLocaleString()} providers` : 'Providers'}
            {selected.size > 0 && <span className="ml-2 text-sm font-normal text-slate-500">{selected.size} selected</span>}
          </h2>
          <div className="flex rounded-lg border border-slate-200 bg-white p-0.5" role="tablist" aria-label="View">
            {([['list', 'List', List], ['map', 'Map', MapIcon]] as const).map(([k, label, Icon]) => (
              <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm ${view === k ? 'bg-slate-900 font-medium text-white' : 'text-slate-600 hover:bg-slate-50'}`}>
                <Icon size={14} /> {label}
              </button>
            ))}
          </div>
          <Button variant="secondary" disabled={busy !== null || !data?.total} onClick={() => exportCsv(selected.size > 0)}>
            <Download size={16} /> {busy === 'export' ? 'Exporting…' : selected.size ? `Export ${selected.size} selected` : 'Export all (CSV)'}
          </Button>
          <Button disabled={!selected.size || busy !== null} onClick={importSelected}>
            {busy === 'import' ? 'Adding…' : `Add ${selected.size ? Math.min(selected.size, MAX_IMPORT) : ''} to CRM`}
          </Button>
        </div>
        {message && <p className="border-b border-slate-100 bg-emerald-50 px-5 py-2 text-sm text-emerald-800">{message}</p>}

        {view === 'map' ? (
          <>
            {mapData && (
              <p className="border-b border-slate-100 px-5 py-2 text-xs text-slate-500">
                Showing {mapData.points.length.toLocaleString()} of {mapData.total.toLocaleString()} matching providers
                {mapData.points.length === mapData.limit && ' (the newest ones; narrow the filters to see others)'}.
                {mapData.pending > 0 && ` ${mapData.pending.toLocaleString()} are still being located.`}
                {mapData.total - mapData.mapped - mapData.pending > 0 && ` ${(mapData.total - mapData.mapped - mapData.pending).toLocaleString()} have addresses that could not be placed.`}
                <span className="ml-2 inline-flex gap-3">
                  <span className="inline-flex items-center gap-1"><i className="inline-block h-2.5 w-2.5 rounded-full bg-blue-600" /> Individual</span>
                  <span className="inline-flex items-center gap-1"><i className="inline-block h-2.5 w-2.5 rounded-full bg-violet-600" /> Organization</span>
                  <span className="inline-flex items-center gap-1"><i className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-600" /> In CRM</span>
                </span>
              </p>
            )}
            <ProviderMap points={mapData?.points ?? []} />
          </>
        ) : !data && isLoading ? (
          <div className="p-6"><Spinner /></div>
        ) : !data || data.items.length === 0 ? (
          <EmptyState
            title="No providers match these filters"
            description={filters.registeredWithinDays ? 'Try a longer registration period, or search the live NPI Registry above.' : 'Try other filters, or search the live NPI Registry above.'}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="w-10 py-2 pl-5">
                    <input type="checkbox" className="rounded" aria-label="Select all new providers on this page" checked={allPageSelected} disabled={!pageNew.length}
                      onChange={() => setSelected((s) => { const n = new Set(s); pageNew.forEach((p) => (allPageSelected ? n.delete(p.npi) : n.add(p.npi))); return n; })} />
                  </th>
                  <th className="px-3 py-2 font-medium">Provider</th>
                  <th className="px-3 py-2 font-medium">Specialty</th>
                  <th className="px-3 py-2 font-medium">Practice location</th>
                  <th className="px-3 py-2 font-medium">Phone</th>
                  <th className="px-3 py-2 font-medium">Registered</th>
                  <th className="px-5 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((p) => (
                  <tr key={p.npi} className={p.inCrm ? 'bg-slate-50/60' : ''}>
                    <td className="pl-5">
                      <input type="checkbox" className="rounded" aria-label={`Select ${p.name}`} disabled={p.inCrm} checked={selected.has(p.npi)} onChange={() => toggle(p.npi)} />
                    </td>
                    <td className="px-3 py-3">
                      <p className="font-medium">{p.name}</p>
                      <p className="text-xs text-slate-500">
                        {p.entityType === 2 ? 'Organization' : 'Individual'} · NPI {p.npi}
                        {p.entityType === 2 && p.officialName && ` · ${p.officialName}${p.officialTitle ? ` (${p.officialTitle})` : ''}`}
                      </p>
                    </td>
                    <td className="px-3 py-3">
                      <p>{p.taxonomyLabel ?? '—'}</p>
                      {p.taxonomyGroup && <p className="text-xs text-slate-500">{p.taxonomyGroup}</p>}
                    </td>
                    <td className="px-3 py-3 text-slate-600">
                      <p>{[p.address1, p.address2].filter(Boolean).join(', ')}</p>
                      <p className="text-xs text-slate-500">{[p.city, [p.state, p.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ')}</p>
                      {(p.otherLocations?.length ?? 0) > 0 && <Badge className="mt-1 bg-slate-100 text-slate-600">+{p.otherLocations!.length} more location{p.otherLocations!.length > 1 ? 's' : ''}</Badge>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-slate-600">{p.phone ? <a href={`tel:${p.phone}`}>{p.phone}</a> : '—'}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-slate-600">{new Date(p.enumeratedAt).toLocaleDateString(undefined, { timeZone: 'UTC' })}</td>
                    <td className="whitespace-nowrap px-5 py-3 text-right">
                      {p.leadId ? (
                        <Link href={`/leads/${p.leadId}`} className="text-sm font-medium text-emerald-700">In CRM →</Link>
                      ) : (
                        <a href={`https://npiregistry.cms.hhs.gov/provider-view/${p.npi}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-slate-500">
                          Registry <ExternalLink size={12} />
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {view === 'list' && data && data.total > PAGE_SIZE && (
          <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-sm text-slate-600">
            <span>Page {page} of {pages.toLocaleString()}</span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <Button variant="secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          </div>
        )}
        <p className="border-t border-slate-100 px-5 py-2 text-xs text-slate-400">
          Source: NPI Registry, U.S. Centers for Medicare &amp; Medicaid Services (public data). Specialty filters use each provider&apos;s primary taxonomy.
          Map locations from the U.S. Census Bureau geocoder; map data ©{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="underline">OpenStreetMap contributors</a>.
        </p>
      </Card>
    </>
  );
}
