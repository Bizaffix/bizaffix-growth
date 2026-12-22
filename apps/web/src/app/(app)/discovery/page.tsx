'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import useSWR from 'swr';
import { ExternalLink, MapPin, Search, Star } from 'lucide-react';
import { api, fetcher } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { Badge, Button, Card, EmptyState, ErrorText, Field, Input, PageHeader, Spinner } from '@/components/ui';
import { MetaLeadsCard } from '@/components/meta-leads-card';

interface Place {
  placeId: string;
  name: string;
  address: string | null;
  website: string | null;
  websiteUnknown?: boolean;
  phone: string | null;
  rating: number | null;
  reviewCount: number | null;
  category: string | null;
  mapsUrl: string | null;
  signals: string[];
  existingLeadId: string | null;
  importedLeadId?: string;
}
type Source = 'google_maps' | 'openstreetmap';
interface SearchSummary { id: string; query: string; location: string | null; source: Source; resultCount: number; createdAt: string }

const SOURCES: { key: Source; label: string; hint: string }[] = [
  { key: 'google_maps', label: 'Google Maps', hint: 'Most businesses, with ratings. Needs a Google Places key.' },
  { key: 'openstreetmap', label: 'OpenStreetMap (free)', hint: 'No key or card. Fewer businesses, no ratings. Needs a city.' },
];

export default function DiscoveryPage() {
  const { data: status } = useSWR<{ googlePlacesConfigured: boolean }>('/discovery/status', fetcher);
  const [pickedSource, setPickedSource] = useState<Source | null>(null);
  const source: Source = pickedSource ?? (status?.googlePlacesConfigured ? 'google_maps' : 'openstreetmap');
  const [resultSource, setResultSource] = useState<Source>('google_maps');
  const { data: history, mutate: refreshHistory } = useSWR<SearchSummary[]>('/discovery/searches', fetcher);
  const [searchId, setSearchId] = useState<string | null>(null);
  const [results, setResults] = useState<Place[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<'search' | 'import' | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy('search');
    setError('');
    setMessage('');
    try {
      const r = await api<{ id: string; source: Source; results: Place[] }>('/discovery/searches', {
        method: 'POST',
        json: { query: f.get('query'), location: f.get('location') || undefined, onlyWithoutWebsite: f.get('noWebsite') === 'on', source },
      });
      setResultSource(r.source);
      setSearchId(r.id);
      setResults(r.results);
      setSelected(new Set());
      refreshHistory();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function open(id: string, keepMessage = false) {
    const s = await api<{ id: string; source: Source; results: Place[] }>(`/discovery/searches/${id}`);
    setResultSource(s.source);
    setSearchId(s.id);
    setResults(s.results);
    setSelected(new Set());
    if (!keepMessage) setMessage('');
  }

  async function importSelected() {
    if (!searchId) return;
    setBusy('import');
    setError('');
    try {
      const r = await api<{ imported: number }>(`/discovery/searches/${searchId}/import`, { method: 'POST', json: { placeIds: [...selected] } });
      await open(searchId, true);
      setMessage(`${r.imported} lead(s) added. The AI agents are now researching, auditing and scoring them.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const importable = results?.filter((p) => !p.existingLeadId && !p.importedLeadId) ?? [];
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <>
      <PageHeader title="Lead Generation" description="Find businesses on Google Maps or OpenStreetMap, then let the AI agents research, audit and score them." />

      {status && !status.googlePlacesConfigured && source === 'google_maps' && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Google Places is not connected yet. Add <code className="font-mono">GOOGLE_PLACES_API_KEY</code> to the API environment, or search OpenStreetMap for free.
        </div>
      )}

      <Card className="p-6">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="flex rounded-lg border border-slate-200 bg-white p-0.5" role="radiogroup" aria-label="Search source">
            {SOURCES.map((s) => (
              <button
                key={s.key}
                type="button"
                role="radio"
                aria-checked={source === s.key}
                onClick={() => setPickedSource(s.key)}
                className={`rounded-md px-3 py-1.5 text-sm ${source === s.key ? 'bg-slate-900 font-medium text-white' : 'text-slate-600 hover:bg-slate-50'}`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-slate-500">{SOURCES.find((s) => s.key === source)?.hint}</p>
        </div>
        <form onSubmit={search} className="grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <Field label="What kind of business?"><Input name="query" required placeholder="dental clinics, real estate agencies…" /></Field>
          <Field label={source === 'openstreetmap' ? 'Where? (required)' : 'Where?'}><Input name="location" required={source === 'openstreetmap'} placeholder="London, UK" /></Field>
          <Button type="submit" disabled={busy !== null}><Search size={16} /> {busy === 'search' ? 'Searching…' : 'Search'}</Button>
          <label className="flex items-center gap-2 text-sm text-slate-600 sm:col-span-3">
            <input type="checkbox" name="noWebsite" className="rounded" />{' '}
            {source === 'openstreetmap' ? 'Only businesses with no website listed on the map' : 'Only businesses without a website'}
          </label>
          {source === 'openstreetmap' && (
            <p className="text-xs text-slate-500 sm:col-span-3">
              OpenStreetMap often has no website on record even when a business has one, so &quot;Not listed&quot; means unknown. Google Maps is reliable for this.
            </p>
          )}
          {busy === 'search' && source === 'openstreetmap' && (
            <p className="text-xs text-slate-500 sm:col-span-3">The free OpenStreetMap servers can take up to a minute…</p>
          )}
        </form>
        <div className="mt-3"><ErrorText>{error}</ErrorText></div>
      </Card>

      {results && (
        <Card className="mt-6 overflow-x-auto">
          <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-5 py-4">
            <h2 className="mr-auto font-medium">{results.length} businesses found</h2>
            {importable.length > 0 && (
              <button className="text-sm text-brand-600" onClick={() => setSelected(selected.size === importable.length ? new Set() : new Set(importable.map((p) => p.placeId)))}>
                {selected.size === importable.length ? 'Clear selection' : 'Select all new'}
              </button>
            )}
            <Button disabled={!selected.size || busy !== null} onClick={importSelected}>
              {busy === 'import' ? 'Adding…' : `Add ${selected.size || ''} to CRM`}
            </Button>
          </div>
          {message && <p className="border-b border-slate-100 bg-emerald-50 px-5 py-2 text-sm text-emerald-800">{message}</p>}
          {results.length === 0 ? (
            <EmptyState title="No businesses matched" description="Try a broader search or another location." />
          ) : (
            <table className="w-full min-w-[820px] text-sm">
              <tbody className="divide-y divide-slate-100">
                {results.map((p) => {
                  const leadId = p.existingLeadId ?? p.importedLeadId;
                  return (
                    <tr key={p.placeId} className={leadId ? 'bg-slate-50/60' : ''}>
                      <td className="w-10 pl-5">
                        <input type="checkbox" aria-label={`Select ${p.name}`} disabled={!!leadId} checked={selected.has(p.placeId)} onChange={() => toggle(p.placeId)} className="rounded" />
                      </td>
                      <td className="px-3 py-3">
                        <p className="font-medium">{p.name}</p>
                        <p className="text-xs text-slate-500">{[p.category, p.address].filter(Boolean).join(' · ')}</p>
                      </td>
                      <td className="px-3 py-3 text-slate-600">
                        {p.rating != null ? (
                          <span className="inline-flex items-center gap-1"><Star size={14} className="text-amber-500" /> {p.rating} <span className="text-xs text-slate-400">({p.reviewCount ?? 0})</span></span>
                        ) : '—'}
                      </td>
                      <td className="max-w-[200px] truncate px-3 py-3">
                        {p.website ? <a href={p.website} target="_blank" rel="noreferrer" className="text-brand-600">{p.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</a> : p.websiteUnknown || resultSource === 'openstreetmap'
                          ? <span className="text-slate-400" title="OpenStreetMap has no website on record for this business. It may still have one.">Not listed</span>
                          : <span className="text-slate-400">No website</span>}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap gap-1">
                          {p.signals.map((s) => <Badge key={s} className="bg-amber-50 text-amber-800 ring-1 ring-amber-200">{s}</Badge>)}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-5 py-3 text-right">
                        {leadId ? (
                          <Link href={`/leads/${leadId}`} className="text-sm font-medium text-emerald-700">In CRM →</Link>
                        ) : p.mapsUrl ? (
                          <a href={p.mapsUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-slate-500">Map <ExternalLink size={12} /></a>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {resultSource === 'openstreetmap' && (
            <p className="border-t border-slate-100 px-5 py-2 text-xs text-slate-400">
              Data ©{' '}
              <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="underline">OpenStreetMap contributors</a>
              , ODbL. OpenStreetMap has no ratings, so rating signals don&apos;t apply. A website shown as &quot;Not listed&quot; is missing from the map data, which doesn&apos;t mean the business has none.
            </p>
          )}
        </Card>
      )}

      <Card className="mt-6">
        <div className="border-b border-slate-100 px-5 py-4"><h2 className="font-medium">Recent searches</h2></div>
        {!history ? (
          <div className="p-5"><Spinner /></div>
        ) : history.length === 0 ? (
          <EmptyState title="No searches yet" />
        ) : (
          <ul className="divide-y divide-slate-100">
            {history.map((h) => (
              <li key={h.id}>
                <button onClick={() => open(h.id)} className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-slate-50">
                  <MapPin size={16} className="text-slate-400" />
                  <span className="flex-1 text-sm">{h.query}{h.location ? ` in ${h.location}` : ''}</span>
                  <span className="rounded bg-slate-100 px-1.5 text-[11px] text-slate-500">{h.source === 'openstreetmap' ? 'OSM' : 'Google'}</span>
                  <span className="text-xs text-slate-500">{h.resultCount} results · {timeAgo(h.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="border-t border-slate-100 px-5 py-2 text-xs text-slate-400">Search results are kept for 30 days (Google&apos;s terms require this for Google results).</p>
      </Card>

      <MetaLeadsCard />
    </>
  );
}
