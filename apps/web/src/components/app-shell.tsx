'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { Activity, BarChart3, Bot, Gauge, Globe, LayoutDashboard, LogOut, MapPin, Plug, Rocket, Send, Phone, Settings, Users, Sparkles, Stethoscope } from 'lucide-react';
import { fetcher, getToken, setToken } from '@/lib/api';
import type { Me } from '@/lib/types';
import { Spinner } from './ui';
import { NotificationBell } from './notification-bell';

const NAV = [
  { href: '/dashboard', label: 'Overview', icon: LayoutDashboard },
  { href: '/audits', label: 'Website Audits', icon: Gauge },
  { href: '/sites', label: 'My Websites', icon: Globe },
  { href: '/analytics', label: 'Visitor Analytics', icon: BarChart3 },
  { href: '/site-analytics', label: 'Site Analytics', icon: Activity, adminOnly: true },
  { href: '/discovery', label: 'Lead Generation', icon: MapPin },
  { href: '/providers', label: 'US Healthcare (NPI)', icon: Stethoscope },
  { href: '/leads', label: 'CRM & Pipeline', icon: Users },
  { href: '/autopilot', label: 'Autopilot', icon: Rocket },
  { href: '/outreach', label: 'Outreach', icon: Send },
  { href: '/agents', label: 'AI Agents', icon: Bot },
  { href: '/settings/team', label: 'Team', icon: Settings },
  { href: '/settings/integrations', label: 'Integrations', icon: Plug },
];

const COMING_SOON = [{ label: 'Sales Calling', icon: Phone, release: 'R3' }];

export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!getToken()) router.replace('/login');
    else setReady(true);
  }, [router]);

  const { data: me } = useSWR<Me>(ready ? '/auth/me' : null, fetcher);
  // Admin-only pages are hidden from everyone else (the API refuses them too).
  const nav = NAV.filter((item) => !('adminOnly' in item) || me?.role === 'ADMIN');

  if (!ready) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen">
      <aside className="no-print fixed inset-y-0 left-0 hidden w-64 flex-col bg-slate-900 text-slate-300 md:flex">
        <div className="flex items-center gap-2 px-5 py-5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-500 text-white">
            <Sparkles size={18} />
          </div>
          <div>
            <p className="text-sm font-semibold text-white">Bizaffix</p>
            <p className="text-xs text-slate-400">AI Growth Platform</p>
          </div>
          <div className="ml-auto">
            <NotificationBell placement="sidebar" />
          </div>
        </div>
        <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-3 [scrollbar-color:#475569_transparent] [scrollbar-width:thin]">
          {nav.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              className={clsx(
                'flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition',
                pathname.startsWith(href) ? 'bg-slate-800 text-white' : 'hover:bg-slate-800/60 hover:text-white',
              )}
            >
              <Icon size={18} /> {label}
            </Link>
          ))}
          <p className="px-3 pb-1 pt-6 text-xs font-medium uppercase tracking-wider text-slate-500">Coming next</p>
          {COMING_SOON.map(({ label, icon: Icon, release }) => (
            <div key={label} className="flex items-center gap-3 px-3 py-2 text-sm text-slate-500">
              <Icon size={18} /> {label}
              <span className="ml-auto rounded bg-slate-800 px-1.5 text-[10px]">{release}</span>
            </div>
          ))}
        </nav>
        <div className="border-t border-slate-800 p-4">
          <p className="truncate text-sm text-white">{me?.name ?? '…'}</p>
          <p className="truncate text-xs text-slate-400">
            {me?.organization?.name} · {me?.role?.toLowerCase()}
          </p>
          <button
            onClick={() => {
              setToken(null);
              router.replace('/login');
            }}
            className="mt-3 flex items-center gap-2 text-xs text-slate-400 hover:text-white"
          >
            <LogOut size={14} /> Sign out
          </button>
        </div>
      </aside>

      {/* Mobile top nav */}
      <div className="no-print fixed inset-x-0 top-0 z-10 flex items-center gap-1 bg-slate-900 px-3 py-2 md:hidden">
        <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
        {nav.map(({ href, label }) => (
          <Link
            key={href}
            href={href}
            className={clsx('whitespace-nowrap rounded-md px-3 py-1.5 text-xs', pathname.startsWith(href) ? 'bg-slate-700 text-white' : 'text-slate-300')}
          >
            {label}
          </Link>
        ))}
        </div>
        <NotificationBell placement="topbar" />
      </div>

      <main className="min-w-0 flex-1 px-4 pb-10 pt-16 md:ml-64 md:px-8 md:pt-8">{children}</main>
    </div>
  );
}
