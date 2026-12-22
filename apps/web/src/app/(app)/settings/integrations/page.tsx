'use client';

import { useState, type FormEvent } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { Copy, KeyRound, Plus, Send, Trash2, Webhook } from 'lucide-react';
import { WEBHOOK_EVENTS, type WebhookEvent } from '@bizaffix/shared';
import { api, fetcher } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { Badge, Button, Card, EmptyState, ErrorText, Field, Input, PageHeader, Spinner } from '@/components/ui';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api';

interface Delivery {
  id: string;
  event: string;
  status: 'PENDING' | 'SUCCESS' | 'FAILED';
  attempts: number;
  responseCode: number | null;
  error: string | null;
  createdAt: string;
}
interface Endpoint {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  enabled: boolean;
  failureCount: number;
  lastDeliveryAt: string | null;
  createdAt: string;
  deliveries: Delivery[];
}
interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

function CopyBox({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
      <p className="mb-1 text-xs font-medium text-amber-900">{label}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded bg-white px-2 py-1 text-xs">{value}</code>
        <Button
          variant="secondary"
          className="px-2 py-1 text-xs"
          onClick={() => {
            navigator.clipboard?.writeText(value).then(() => setCopied(true)).catch(() => undefined);
          }}
        >
          <Copy size={14} /> {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}

export default function IntegrationsPage() {
  return (
    <>
      <PageHeader
        title="Integrations"
        description="Connect n8n (or Zapier, Make…) to this app. Events are sent out as webhooks the moment they happen, and tools can add leads with an API key."
      />
      <div className="space-y-6">
        <Webhooks />
        <ApiKeys />
        <N8nGuide />
      </div>
    </>
  );
}

/* ---------------- Webhooks ---------------- */

function Webhooks() {
  const { data, mutate } = useSWR<Endpoint[]>('/integrations/webhooks', fetcher, { refreshInterval: 15_000 });
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState('');

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-5 py-4">
        <Webhook size={18} className="text-brand-600" />
        <div className="mr-auto">
          <h2 className="font-medium">Outgoing webhooks</h2>
          <p className="text-xs text-slate-500">Signed JSON to your n8n Webhook URL. Failed deliveries are retried 6 times over about 15 minutes.</p>
        </div>
        {!adding && <Button onClick={() => setAdding(true)}><Plus size={16} /> Add webhook</Button>}
      </div>
      {secret && (
        <div className="border-b border-slate-100 p-5">
          <CopyBox label="Signing secret (shown once). Use it to verify the x-bizaffix-signature header, or ignore it if you don't verify." value={secret} />
        </div>
      )}
      {adding && (
        <AddWebhook
          onCancel={() => setAdding(false)}
          onCreated={async (s) => {
            setAdding(false);
            setSecret(s);
            await mutate();
          }}
        />
      )}
      {!data ? (
        <div className="p-5"><Spinner /></div>
      ) : data.length === 0 && !adding ? (
        <EmptyState title="No webhooks yet" description="Add your n8n Webhook node URL to get leads, replies, meetings and website alerts in n8n." />
      ) : (
        <ul className="divide-y divide-slate-100">
          {data.map((ep) => <EndpointRow key={ep.id} ep={ep} onChange={() => mutate()} onSecret={setSecret} />)}
        </ul>
      )}
    </Card>
  );
}

function EventPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const all = value.includes('*');
  const toggle = (e: string) => onChange(value.includes(e) ? value.filter((x) => x !== e) : [...value.filter((x) => x !== '*'), e]);
  return (
    <div>
      <label className="mb-2 flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={all} onChange={() => onChange(all ? [] : ['*'])} className="accent-brand-600" /> All events (including new ones added later)
      </label>
      {!all && (
        <div className="grid gap-1.5 sm:grid-cols-2">
          {(Object.entries(WEBHOOK_EVENTS) as [WebhookEvent, string][]).map(([e, label]) => (
            <label key={e} className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={value.includes(e)} onChange={() => toggle(e)} className="mt-0.5 accent-brand-600" />
              <span><code className="text-xs text-brand-700">{e}</code><span className="block text-xs text-slate-500">{label}</span></span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function AddWebhook({ onCancel, onCreated }: { onCancel: () => void; onCreated: (secret: string) => Promise<void> }) {
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [events, setEvents] = useState<string[]>(['*']);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ id: string; secret: string }>('/integrations/webhooks', { method: 'POST', json: { url, description: description || null, events } });
      await onCreated(r.secret);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4 border-b border-slate-100 bg-slate-50 p-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Webhook URL" hint="From n8n: Webhook node → Production URL (method POST).">
          <Input required type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://n8n.bizaffix.com/webhook/…" />
        </Field>
        <Field label="Description (optional)">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="n8n: leads to Google Sheets + WhatsApp" />
        </Field>
      </div>
      <EventPicker value={events} onChange={setEvents} />
      <ErrorText>{error}</ErrorText>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !events.length}>{busy ? 'Saving…' : 'Save webhook'}</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function EndpointRow({ ep, onChange, onSecret }: { ep: Endpoint; onChange: () => void; onSecret: (s: string) => void }) {
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [events, setEvents] = useState(ep.events);

  async function act(kind: 'test' | 'toggle' | 'delete' | 'secret' | 'events') {
    setBusy(kind);
    setMsg('');
    setError('');
    try {
      if (kind === 'test') {
        const r = await api<{ ok: boolean; error?: string }>(`/integrations/webhooks/${ep.id}/test`, { method: 'POST' });
        if (r.ok) setMsg('Test event delivered.');
        else setError(`Test failed: ${r.error}`);
      }
      if (kind === 'toggle') await api(`/integrations/webhooks/${ep.id}`, { method: 'PATCH', json: { enabled: !ep.enabled } });
      if (kind === 'delete') {
        if (!confirm('Delete this webhook? Events will stop being sent to it.')) return setBusy('');
        await api(`/integrations/webhooks/${ep.id}`, { method: 'DELETE' });
      }
      if (kind === 'secret') onSecret((await api<{ secret: string }>(`/integrations/webhooks/${ep.id}/secret`)).secret);
      if (kind === 'events') {
        await api(`/integrations/webhooks/${ep.id}`, { method: 'PATCH', json: { events } });
        setEditing(false);
      }
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <li className="p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <code className="break-all text-sm">{ep.url}</code>
            <Badge className={ep.enabled ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}>{ep.enabled ? 'on' : 'paused'}</Badge>
            {ep.failureCount > 0 && <Badge className="bg-rose-100 text-rose-700">{ep.failureCount} failed in a row</Badge>}
          </div>
          {ep.description && <p className="mt-0.5 text-sm text-slate-500">{ep.description}</p>}
          <div className="mt-2 flex flex-wrap gap-1">
            {ep.events.map((e) => <span key={e} className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">{e === '*' ? 'all events' : e}</span>)}
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          <Button variant="secondary" className="px-2.5 py-1 text-xs" onClick={() => act('test')} disabled={!!busy}><Send size={14} /> {busy === 'test' ? 'Sending…' : 'Send test'}</Button>
          <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setEditing((x) => !x)}>Events</Button>
          <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => act('secret')} disabled={!!busy}>Secret</Button>
          <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => act('toggle')} disabled={!!busy}>{ep.enabled ? 'Pause' : 'Turn on'}</Button>
          <Button variant="ghost" className="px-2 py-1 text-xs text-slate-400 hover:text-rose-600" onClick={() => act('delete')} disabled={!!busy} aria-label="Delete webhook"><Trash2 size={14} /></Button>
        </div>
      </div>
      {editing && (
        <div className="mt-3 space-y-3 rounded-lg bg-slate-50 p-4">
          <EventPicker value={events} onChange={setEvents} />
          <Button className="px-3 py-1.5 text-sm" onClick={() => act('events')} disabled={!events.length || !!busy}>Save events</Button>
        </div>
      )}
      {msg && <p className="mt-2 text-sm text-emerald-700">{msg}</p>}
      <div className="mt-2"><ErrorText>{error}</ErrorText></div>
      {ep.deliveries.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-left text-slate-400">
              <tr><th className="py-1 pr-3 font-medium">Event</th><th className="py-1 pr-3 font-medium">Result</th><th className="py-1 pr-3 font-medium">Tries</th><th className="py-1 pr-3 font-medium">When</th><th className="py-1 font-medium">Error</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ep.deliveries.map((d) => (
                <tr key={d.id}>
                  <td className="py-1 pr-3"><code>{d.event}</code></td>
                  <td className="py-1 pr-3">
                    <span className={clsx('font-medium', d.status === 'SUCCESS' ? 'text-emerald-600' : d.status === 'FAILED' ? 'text-rose-600' : 'text-amber-600')}>
                      {d.status === 'SUCCESS' ? `✓ ${d.responseCode}` : d.status === 'FAILED' ? `✕ ${d.responseCode ?? ''}` : 'retrying'}
                    </span>
                  </td>
                  <td className="py-1 pr-3 tabular-nums">{d.attempts}</td>
                  <td className="whitespace-nowrap py-1 pr-3 text-slate-500">{timeAgo(d.createdAt)}</td>
                  <td className="max-w-xs truncate py-1 text-slate-500" title={d.error ?? ''}>{d.error ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </li>
  );
}

/* ---------------- API keys ---------------- */

function ApiKeys() {
  const { data, mutate } = useSWR<ApiKey[]>('/integrations/api-keys', fetcher);
  const [name, setName] = useState('');
  const [newKey, setNewKey] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ key: string }>('/integrations/api-keys', { method: 'POST', json: { name } });
      setNewKey(r.key);
      setName('');
      await mutate();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function revoke(k: ApiKey) {
    if (!confirm(`Revoke "${k.name}"? Tools using it will stop working.`)) return;
    await api(`/integrations/api-keys/${k.id}`, { method: 'DELETE' }).catch((e) => setError((e as Error).message));
    await mutate();
  }

  return (
    <Card>
      <div className="flex items-center gap-3 border-b border-slate-100 px-5 py-4">
        <KeyRound size={18} className="text-brand-600" />
        <div>
          <h2 className="font-medium">API keys</h2>
          <p className="text-xs text-slate-500">Let n8n or your website create leads in this app. Research, audit and scoring start automatically.</p>
        </div>
      </div>
      <form onSubmit={create} className="flex flex-wrap gap-2 border-b border-slate-100 p-5">
        <Input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Key name, e.g. n8n" className="max-w-xs" />
        <Button type="submit" disabled={busy}><Plus size={16} /> Create key</Button>
        <div className="w-full"><ErrorText>{error}</ErrorText></div>
        {newKey && <div className="w-full"><CopyBox label="Your new API key (shown once). Store it in n8n as a Header Auth credential: name x-api-key." value={newKey} /></div>}
      </form>
      {!data ? (
        <div className="p-5"><Spinner /></div>
      ) : data.length === 0 ? (
        <p className="px-5 py-4 text-sm text-slate-500">No API keys yet.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {data.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
              <span className={clsx('font-medium', k.revokedAt && 'text-slate-400 line-through')}>{k.name}</span>
              <code className="text-xs text-slate-500">{k.prefix}…</code>
              <span className="text-xs text-slate-400">created {timeAgo(k.createdAt)} · {k.lastUsedAt ? `last used ${timeAgo(k.lastUsedAt)}` : 'never used'}</span>
              {k.revokedAt ? <Badge className="ml-auto bg-slate-100 text-slate-500">revoked</Badge> : <Button variant="ghost" className="ml-auto px-2 py-1 text-xs text-rose-600" onClick={() => revoke(k)}>Revoke</Button>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ---------------- n8n guide ---------------- */

function N8nGuide() {
  return (
    <Card className="p-5">
      <h2 className="mb-3 font-medium">Connect n8n in 3 steps</h2>
      <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">
        <li>
          <b>Receive events:</b> in n8n add a <b>Webhook</b> node (HTTP method <b>POST</b>), copy its <b>Production URL</b>, add it above, choose events, click <b>Send test</b>. Every event looks like{' '}
          <code className="text-xs">{'{ id, event, occurredAt, data: { lead: { company, stage, url, … } } }'}</code>. Use a <b>Switch</b> node on <code className="text-xs">event</code> to route them.
        </li>
        <li>
          <b>Do something:</b> e.g. <i>reply.interested</i> → WhatsApp / ClickUp task, <i>meeting.booked</i> → Google Sheets row, <i>website.down</i> → SMS to the on-call person.
        </li>
        <li>
          <b>Send leads in (optional):</b> create an API key, then use an <b>HTTP Request</b> node:
        </li>
      </ol>
      <pre className="mt-3 overflow-x-auto rounded-lg bg-slate-900 p-4 text-xs leading-relaxed text-slate-100">{`POST ${API_URL}/v1/leads
x-api-key: biz_…
Content-Type: application/json

{
  "company": { "name": "Smile Dental", "website": "smiledental.ae", "city": "Dubai", "country": "UAE" },
  "contact": { "name": "Sara Khan", "email": "sara@smiledental.ae" },
  "notes": "From the website contact form",
  "source": "website_form"
}`}</pre>
      <p className="mt-2 text-xs text-slate-500">
        Also available: <code>GET {API_URL}/v1/me</code> (test the key) and <code>GET {API_URL}/v1/leads?stage=INTERESTED&amp;updatedSince=2026-01-01T00:00:00Z</code>. A company that already has an open lead returns 409 with its leadId.
      </p>
    </Card>
  );
}
