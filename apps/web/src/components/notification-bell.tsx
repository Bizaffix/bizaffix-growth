'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { AlertTriangle, Bell, BellRing, CalendarCheck, CheckCheck, Globe, Mail, MessageSquareReply, Rocket, X } from 'lucide-react';
import { api, fetcher } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { disablePush, enablePush, isIosNotInstalled, pushState, type PushState } from '@/lib/push';

interface Notice {
  id: string;
  type: string;
  title: string;
  body: string;
  url: string | null;
  readAt: string | null;
  createdAt: string;
}
type PrefKey = 'reply' | 'meeting' | 'approval' | 'autopilot' | 'monitor' | 'problem';
interface Prefs {
  prefs: Record<PrefKey, boolean>;
  devices: number;
  pushAvailable: boolean;
}

const ICONS: Record<string, typeof Bell> = { reply: MessageSquareReply, meeting: CalendarCheck, approval: Mail, autopilot: Rocket, monitor: Globe, problem: AlertTriangle };
const PREF_LABELS: Record<PrefKey, string> = {
  reply: 'Replies from leads',
  meeting: 'Meetings booked',
  approval: 'Emails waiting for approval',
  autopilot: 'Autopilot found new leads',
  monitor: 'Daily website checks',
  problem: 'Problems (bounces, failed sends)',
};

/** Bell with unread count, the notification list, and the switch for browser push. */
export function NotificationBell({ placement }: { placement: 'sidebar' | 'topbar' }) {
  const [open, setOpen] = useState(false);
  const { data, mutate } = useSWR<{ items: Notice[]; unread: number }>('/notifications', fetcher, { refreshInterval: 30_000 });
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const unread = data?.unread ?? 0;
  async function readAll() {
    await api('/notifications/read-all', { method: 'POST' });
    await mutate();
  }
  async function openNotice(n: Notice) {
    if (!n.readAt) api(`/notifications/${n.id}/read`, { method: 'POST' }).then(() => mutate());
    setOpen(false);
  }

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
        aria-expanded={open}
        className={clsx('relative rounded-lg p-2 transition', placement === 'sidebar' ? 'text-slate-400 hover:bg-slate-800 hover:text-white' : 'text-slate-300 hover:text-white')}
      >
        {unread ? <BellRing size={18} /> : <Bell size={18} />}
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 min-w-[18px] rounded-full bg-rose-500 px-1 text-center text-[10px] font-semibold leading-[18px] text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className={clsx(
            'fixed z-50 flex max-h-[80vh] w-[min(24rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-900 shadow-xl',
            placement === 'sidebar' ? 'left-[16.5rem] top-4' : 'right-2 top-12',
          )}
        >
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <p className="font-medium">Notifications</p>
            <div className="flex items-center gap-1">
              {unread > 0 && (
                <button onClick={readAll} className="flex items-center gap-1 rounded px-2 py-1 text-xs text-slate-500 hover:bg-slate-100">
                  <CheckCheck size={14} /> Mark all read
                </button>
              )}
              <button onClick={() => setOpen(false)} aria-label="Close" className="rounded p-1 text-slate-400 hover:text-slate-700"><X size={16} /></button>
            </div>
          </div>

          <PushSettings />

          <ul className="flex-1 divide-y divide-slate-100 overflow-y-auto">
            {!data ? null : data.items.length === 0 ? (
              <li className="px-4 py-8 text-center text-sm text-slate-500">No notifications yet.</li>
            ) : (
              data.items.map((n) => {
                const Icon = ICONS[n.type] ?? Bell;
                const content = (
                  <div className={clsx('flex gap-3 px-4 py-3 text-left hover:bg-slate-50', !n.readAt && 'bg-brand-50/40')}>
                    <Icon size={16} className={clsx('mt-0.5 shrink-0', n.type === 'problem' ? 'text-rose-500' : 'text-brand-600')} />
                    <div className="min-w-0 flex-1">
                      <p className={clsx('text-sm', !n.readAt && 'font-medium')}>{n.title}</p>
                      <p className="line-clamp-2 text-xs text-slate-500">{n.body}</p>
                      <p className="mt-0.5 text-[11px] text-slate-400">{timeAgo(n.createdAt)}</p>
                    </div>
                    {!n.readAt && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand-600" aria-label="unread" />}
                  </div>
                );
                return (
                  <li key={n.id}>
                    {n.url ? <Link href={n.url} onClick={() => openNotice(n)}>{content}</Link> : <button className="w-full" onClick={() => openNotice(n)}>{content}</button>}
                  </li>
                );
              })
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

function PushSettings() {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [showPrefs, setShowPrefs] = useState(false);
  const { data: prefs, mutate } = useSWR<Prefs>('/notifications/prefs', fetcher);

  useEffect(() => {
    pushState().then(setState).catch(() => setState('unsupported'));
  }, []);

  async function toggle() {
    setBusy(true);
    setMsg('');
    try {
      const next = state === 'on' ? await disablePush() : await enablePush();
      setState(next);
      if (next === 'denied') setMsg('Notifications are blocked for this site. Allow them in the browser’s site settings (lock icon in the address bar).');
      await mutate();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function test() {
    setMsg('');
    await api('/notifications/test', { method: 'POST' });
    setMsg('Test sent. It should pop up in a few seconds.');
  }
  async function setPref(k: PrefKey, v: boolean) {
    await mutate(api<Prefs>('/notifications/prefs', { method: 'PUT', json: { [k]: v } }), { revalidate: false });
  }

  if (state === null) return null;
  return (
    <div className="border-b border-slate-100 bg-slate-50 px-4 py-3 text-xs">
      {state === 'unsupported' ? (
        <p className="text-slate-500">
          {isIosNotInstalled() ? 'On iPhone: tap Share → “Add to Home Screen”, open the app from there, then turn on push notifications.' : 'This browser does not support push notifications.'}
        </p>
      ) : state === 'unavailable' ? (
        <p className="text-slate-500">Push notifications are not set up on the server (VAPID keys missing).</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-slate-600">
            Push on this device: <b className={state === 'on' ? 'text-emerald-600' : 'text-slate-500'}>{state === 'on' ? 'On' : state === 'denied' ? 'Blocked' : 'Off'}</b>
          </span>
          <button onClick={toggle} disabled={busy || state === 'denied'} className="rounded-md bg-brand-600 px-2.5 py-1 font-medium text-white hover:bg-brand-700 disabled:opacity-50">
            {busy ? '…' : state === 'on' ? 'Turn off' : 'Turn on'}
          </button>
          {state === 'on' && <button onClick={test} className="rounded-md border border-slate-200 bg-white px-2.5 py-1 hover:bg-slate-100">Send test</button>}
          <button onClick={() => setShowPrefs((s) => !s)} className="ml-auto text-brand-600">{showPrefs ? 'Hide' : 'Choose what'}</button>
        </div>
      )}
      {showPrefs && prefs && (
        <ul className="mt-2 space-y-1">
          {(Object.keys(PREF_LABELS) as PrefKey[]).map((k) => (
            <li key={k}>
              <label className="flex items-center gap-2 text-slate-600">
                <input type="checkbox" checked={prefs.prefs[k]} onChange={(e) => setPref(k, e.target.checked)} className="accent-brand-600" />
                {PREF_LABELS[k]}
              </label>
            </li>
          ))}
          <li className="pt-1 text-slate-400">These choose what pops up on your devices ({prefs.devices} connected). Everything still appears in this list.</li>
        </ul>
      )}
      {msg && <p className="mt-2 text-slate-600">{msg}</p>}
    </div>
  );
}
