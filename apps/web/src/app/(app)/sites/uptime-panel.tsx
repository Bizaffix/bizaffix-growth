'use client';

import { useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { Activity, AlertOctagon, Lock, MessageCircle, MessageSquareShare, RefreshCw, Settings2 } from 'lucide-react';
import { api, fetcher } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { Button, Card, ErrorText, Field, Input, Select } from '@/components/ui';

export interface UptimeSite {
  id: string;
  url: string;
  name: string;
  enabled: boolean;
  runHour: number;
  uptimeEnabled: boolean;
  uptimeIntervalMin: number;
  keyword: string | null;
  uptimeStatus: 'UNKNOWN' | 'UP' | 'SLOW' | 'DOWN';
  lastCheckAt: string | null;
  lastStatusCode: number | null;
  lastResponseMs: number | null;
  lastError: string | null;
  sslExpiresAt: string | null;
  uptime: {
    uptime24h: number | null;
    uptime7d: number | null;
    avgResponseMs24h: number | null;
    recent: { checkedAt: string; ok: boolean; responseMs: number | null; errorKind: string | null }[];
    incidents: { id: string; startedAt: string; resolvedAt: string | null; cause: string }[];
  };
}

const STATUS = {
  UP: { label: 'Up', dot: 'bg-emerald-500', text: 'text-emerald-700', bg: 'bg-emerald-50' },
  SLOW: { label: 'Slow', dot: 'bg-amber-500', text: 'text-amber-800', bg: 'bg-amber-50' },
  DOWN: { label: 'Down', dot: 'bg-rose-500', text: 'text-rose-700', bg: 'bg-rose-50' },
  UNKNOWN: { label: 'Not checked yet', dot: 'bg-slate-300', text: 'text-slate-600', bg: 'bg-slate-50' },
} as const;

const dur = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

/** Live uptime status, last checks as bars, current fault, incidents and settings for one site. */
export function UptimePanel({ site: s, onChange }: { site: UptimeSite; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const st = STATUS[s.uptimeEnabled ? s.uptimeStatus : 'UNKNOWN'];
  const sslDays = s.sslExpiresAt ? Math.floor((new Date(s.sslExpiresAt).getTime() - Date.now()) / 86_400_000) : null;
  const open = s.uptime.incidents.find((i) => !i.resolvedAt);
  const maxMs = Math.max(1000, ...s.uptime.recent.map((r) => r.responseMs ?? 0));

  async function checkNow() {
    setBusy(true);
    setError('');
    try {
      await api(`/sites/${s.id}/uptime-check`, { method: 'POST' });
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 rounded-lg border border-slate-200">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3">
        <span className={clsx('inline-flex items-center gap-2 rounded-full px-2.5 py-1 text-sm font-medium', st.bg, st.text)}>
          <span className={clsx('h-2.5 w-2.5 rounded-full', st.dot, s.uptimeStatus === 'DOWN' && 'animate-pulse')} />
          {s.uptimeEnabled ? st.label : 'Uptime monitoring off'}
          {s.uptimeStatus === 'DOWN' && open && ` for ${dur(Date.now() - new Date(open.startedAt).getTime())}`}
        </span>
        {s.uptimeEnabled && (
          <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
            <div><dt className="inline text-slate-500">24h </dt><dd className="inline font-medium tabular-nums">{s.uptime.uptime24h != null ? `${s.uptime.uptime24h}%` : '—'}</dd></div>
            <div><dt className="inline text-slate-500">7 days </dt><dd className="inline font-medium tabular-nums">{s.uptime.uptime7d != null ? `${s.uptime.uptime7d}%` : '—'}</dd></div>
            <div><dt className="inline text-slate-500">Response </dt><dd className="inline font-medium tabular-nums">{s.lastResponseMs != null ? `${(s.lastResponseMs / 1000).toFixed(2)}s` : '—'}</dd></div>
            {sslDays != null && (
              <div className={clsx(sslDays <= 14 && 'text-rose-600')}>
                <dt className="inline"><Lock size={13} className="mr-0.5 inline align-[-2px]" /> SSL </dt>
                <dd className="inline font-medium">{sslDays < 0 ? 'expired' : `${sslDays} days left`}</dd>
              </div>
            )}
          </dl>
        )}
        <div className="ml-auto flex items-center gap-1">
          {s.uptimeEnabled && (
            <span className="mr-1 text-xs text-slate-400">every {s.uptimeIntervalMin} min{s.lastCheckAt ? ` · checked ${timeAgo(s.lastCheckAt)}` : ''}</span>
          )}
          <Button variant="ghost" className="px-2 py-1 text-xs" onClick={checkNow} disabled={busy || !s.uptimeEnabled}>
            <RefreshCw size={14} className={busy ? 'animate-spin' : ''} /> {busy ? 'Checking…' : 'Check now'}
          </Button>
          <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setEditing((e) => !e)} aria-expanded={editing}>
            <Settings2 size={14} /> Settings
          </Button>
        </div>
      </div>

      {s.uptimeEnabled && s.uptimeStatus === 'DOWN' && s.lastError && (
        <div className="flex gap-2 border-t border-rose-100 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <AlertOctagon size={18} className="mt-0.5 shrink-0" />
          <div>
            <p className="font-medium">Fault: {s.lastError}</p>
            {open && <p className="text-xs text-rose-700/80">Since {new Date(open.startedAt).toLocaleString()}</p>}
          </div>
        </div>
      )}

      {s.uptimeEnabled && s.uptime.recent.length > 0 && (
        <div className="border-t border-slate-100 px-4 py-3">
          <div className="flex h-10 items-end gap-[2px]" role="img" aria-label={`Last ${s.uptime.recent.length} checks: ${s.uptime.recent.filter((r) => !r.ok).length} failed`}>
            {s.uptime.recent.map((r, i) => (
              <div
                key={i}
                title={`${new Date(r.checkedAt).toLocaleString()} · ${r.ok ? `${r.responseMs} ms` : `failed (${r.errorKind})`}`}
                className={clsx('min-w-[3px] flex-1 rounded-sm', r.ok ? ((r.responseMs ?? 0) > 5000 ? 'bg-amber-400' : 'bg-emerald-400') : 'bg-rose-500')}
                style={{ height: r.ok ? `${Math.max(15, ((r.responseMs ?? 0) / maxMs) * 100)}%` : '100%' }}
              />
            ))}
          </div>
          <p className="mt-1 flex justify-between text-[11px] text-slate-400">
            <span>Last {s.uptime.recent.length} checks (bar height = response time)</span>
            {s.uptime.avgResponseMs24h != null && <span>avg {(s.uptime.avgResponseMs24h / 1000).toFixed(2)}s today</span>}
          </p>
        </div>
      )}

      {s.uptime.incidents.length > 0 && (
        <div className="border-t border-slate-100 px-4 py-3">
          <p className="mb-1 text-xs font-medium text-slate-600">Recent incidents</p>
          <ul className="space-y-1 text-xs">
            {s.uptime.incidents.map((i) => (
              <li key={i.id} className="flex flex-wrap gap-x-2">
                <span className={i.resolvedAt ? 'text-slate-500' : 'font-medium text-rose-600'}>{new Date(i.startedAt).toLocaleString()}</span>
                <span className="text-slate-400">·</span>
                <span className="text-slate-600">{i.resolvedAt ? `down ${dur(new Date(i.resolvedAt).getTime() - new Date(i.startedAt).getTime())}` : 'ongoing'}</span>
                <span className="text-slate-400">·</span>
                <span className="text-slate-600">{i.cause}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {editing && <UptimeSettings site={s} onSaved={() => { setEditing(false); onChange(); }} />}
      <div className="px-4"><ErrorText>{error}</ErrorText></div>
    </div>
  );
}

function UptimeSettings({ site: s, onSaved }: { site: UptimeSite; onSaved: () => void }) {
  const [on, setOn] = useState(s.uptimeEnabled);
  const [interval, setInterval] = useState(s.uptimeIntervalMin);
  const [keyword, setKeyword] = useState(s.keyword ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    setBusy(true);
    setError('');
    try {
      await api(`/sites/${s.id}`, {
        method: 'PUT',
        json: { url: s.url, name: s.name, enabled: s.enabled, runHour: s.runHour, uptimeEnabled: on, uptimeIntervalMin: interval, keyword: keyword.trim() || null },
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-3 border-t border-slate-100 bg-slate-50 px-4 py-4 sm:grid-cols-[auto_1fr_2fr_auto] sm:items-end">
      <label className="flex items-center gap-2 pb-2 text-sm">
        <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} className="accent-brand-600" /> Monitor uptime
      </label>
      <Field label="Check every">
        <Select value={interval} onChange={(e) => setInterval(Number(e.target.value))} disabled={!on}>
          {[1, 2, 5, 10, 15, 30, 60].map((m) => <option key={m} value={m}>{m} minute{m === 1 ? '' : 's'}</option>)}
        </Select>
      </Field>
      <Field label="Text that must be on the page (optional)" hint="Catches blank, error or hacked pages that still load.">
        <Input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="e.g. Bizaffix" disabled={!on} />
      </Field>
      <Button onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
      <div className="sm:col-span-4"><ErrorText>{error}</ErrorText></div>
    </div>
  );
}

/** Connect a Slack channel (Incoming Webhook) for website alerts. */
export function SlackCard() {
  const { data, mutate } = useSWR<{ configured: boolean; dailySummary: boolean }>('/notifications/slack', fetcher);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  if (!data) return null;

  async function act(kind: 'save' | 'test' | 'remove' | 'summary') {
    setBusy(kind);
    setMsg('');
    setError('');
    try {
      if (kind === 'save') {
        await api('/notifications/slack', { method: 'PUT', json: { webhookUrl: url } });
        await api('/notifications/slack/test', { method: 'POST' });
        setUrl('');
        setOpen(false);
        setMsg('Connected. A test message was posted to your Slack channel.');
      }
      if (kind === 'test') {
        await api('/notifications/slack/test', { method: 'POST' });
        setMsg('Test message sent to Slack.');
      }
      if (kind === 'remove') await api('/notifications/slack', { method: 'PUT', json: { webhookUrl: null } });
      if (kind === 'summary') await api('/notifications/slack', { method: 'PUT', json: { dailySummary: !data!.dailySummary } });
      await mutate();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <Card className="mb-5 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <MessageSquareShare size={18} className={data.configured ? 'text-emerald-600' : 'text-slate-400'} />
        <p className="text-sm">
          <b>Slack alerts:</b>{' '}
          {data.configured ? <span className="text-emerald-700">connected (down / back up / SSL{data.dailySummary ? ' / daily summary' : ''})</span> : <span className="text-slate-500">not connected</span>}
        </p>
        <div className="ml-auto flex flex-wrap gap-2">
          {data.configured && (
            <>
              <label className="flex items-center gap-1.5 text-xs text-slate-600">
                <input type="checkbox" checked={data.dailySummary} onChange={() => act('summary')} className="accent-brand-600" /> Post daily audit summary
              </label>
              <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => act('test')} disabled={!!busy}>Send test</Button>
              <Button variant="ghost" className="px-2 py-1 text-xs text-rose-600" onClick={() => act('remove')} disabled={!!busy}>Disconnect</Button>
            </>
          )}
          <Button variant="secondary" className="px-2.5 py-1 text-xs" onClick={() => setOpen((o) => !o)}>
            <Activity size={14} /> {data.configured ? 'Change channel' : 'Connect Slack'}
          </Button>
        </div>
      </div>
      {open && (
        <div className="mt-3 space-y-2 border-t border-slate-100 pt-3 text-sm">
          <ol className="list-decimal space-y-0.5 pl-5 text-slate-600">
            <li>Open <a className="text-brand-600 underline" href="https://api.slack.com/apps?new_app=1" target="_blank" rel="noreferrer">api.slack.com/apps</a> → <b>Create New App</b> → <b>From scratch</b> (name it “Bizaffix alerts”, pick your workspace).</li>
            <li>In the app: <b>Incoming Webhooks</b> → turn it <b>On</b> → <b>Add New Webhook to Workspace</b> → choose a channel (e.g. #website-alerts) → <b>Allow</b>.</li>
            <li>Copy the <b>Webhook URL</b> (starts with https://hooks.slack.com/) and paste it here.</li>
          </ol>
          <div className="flex flex-wrap gap-2">
            <Input type="password" autoComplete="off" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://hooks.slack.com/services/…" className="min-w-0 flex-1" />
            <Button onClick={() => act('save')} disabled={!url.trim() || !!busy}>{busy === 'save' ? 'Connecting…' : 'Save & send test'}</Button>
          </div>
        </div>
      )}
      {msg && <p className="mt-2 text-sm text-emerald-700">{msg}</p>}
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

interface WhatsAppSettings {
  numbers: string[];
  template: string;
  language: string;
  serverReady: boolean;
}

/** Phones that get website alerts on WhatsApp (Meta Cloud API, approved template). */
export function WhatsAppCard() {
  const { data, mutate } = useSWR<WhatsAppSettings>('/notifications/whatsapp', fetcher);
  const [open, setOpen] = useState(false);
  const [numbers, setNumbers] = useState('');
  const [template, setTemplate] = useState('');
  const [language, setLanguage] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  if (!data) return null;
  const connected = data.numbers.length > 0;

  function toggle() {
    if (!open) {
      setNumbers(data!.numbers.join(', '));
      setTemplate(data!.template);
      setLanguage(data!.language);
    }
    setOpen(!open);
  }

  async function act(kind: 'save' | 'test' | 'remove') {
    setBusy(kind);
    setMsg('');
    setError('');
    try {
      if (kind === 'save') {
        await api('/notifications/whatsapp', { method: 'PUT', json: { numbers: numbers.split(/[,;\n]/).map((n) => n.trim()).filter(Boolean), template, language } });
        setOpen(false);
        setMsg('Saved. Send a test to check it arrives.');
      }
      if (kind === 'test') {
        await api('/notifications/whatsapp/test', { method: 'POST' });
        setMsg('WhatsApp accepted the test message. It should arrive in a few seconds.');
      }
      if (kind === 'remove') {
        await api('/notifications/whatsapp', { method: 'PUT', json: { numbers: [] } });
        setOpen(false);
      }
      await mutate();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <Card className="mb-5 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <MessageCircle size={18} className={connected && data.serverReady ? 'text-emerald-600' : 'text-slate-400'} />
        <p className="text-sm">
          <b>WhatsApp alerts:</b>{' '}
          {!connected ? (
            <span className="text-slate-500">not connected</span>
          ) : data.serverReady ? (
            <span className="text-emerald-700">on for {data.numbers.join(', ')} (down / back up / SSL)</span>
          ) : (
            <span className="text-amber-800">numbers saved, but not sending yet</span>
          )}
        </p>
        <div className="ml-auto flex flex-wrap gap-2">
          {connected && (
            <>
              <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => act('test')} disabled={!!busy || !data.serverReady}>{busy === 'test' ? 'Sending…' : 'Send test'}</Button>
              <Button variant="ghost" className="px-2 py-1 text-xs text-rose-600" onClick={() => act('remove')} disabled={!!busy}>Disconnect</Button>
            </>
          )}
          <Button variant="secondary" className="px-2.5 py-1 text-xs" onClick={toggle} aria-expanded={open}>
            <Activity size={14} /> {connected ? 'Change' : 'Connect WhatsApp'}
          </Button>
        </div>
      </div>
      {!data.serverReady && (connected || open) && (
        <p className="mt-2 text-sm text-amber-800">WhatsApp is not set up on the server. Add WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN to the API settings and restart it.</p>
      )}
      {open && (
        <div className="mt-3 space-y-3 border-t border-slate-100 pt-3 text-sm">
          <p className="text-slate-600">
            In Meta’s WhatsApp Manager, create a <b>Utility</b> message template with this body and wait for approval:
          </p>
          <pre className="whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs text-slate-700">{'Website alert: {{1}}\nDetails: {{2}}\nWebsite: {{3}}\nSent by Bizaffix website monitoring.'}</pre>
          <div className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr]">
            <Field label="WhatsApp numbers" hint="With country code. Up to 5, separated by commas.">
              <Input value={numbers} onChange={(e) => setNumbers(e.target.value)} placeholder="+923001234567" />
            </Field>
            <Field label="Template name"><Input value={template} onChange={(e) => setTemplate(e.target.value)} placeholder="website_alert" /></Field>
            <Field label="Template language" hint="As shown in Meta, e.g. en or en_US."><Input value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="en" /></Field>
          </div>
          <Button onClick={() => act('save')} disabled={!numbers.trim() || !!busy}>{busy === 'save' ? 'Saving…' : 'Save'}</Button>
        </div>
      )}
      {msg && <p className="mt-2 text-sm text-emerald-700">{msg}</p>}
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}
