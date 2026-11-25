'use client';

import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { CalendarCheck, Clock, Sparkles, Video } from 'lucide-react';
import { api } from '@/lib/api';
import { Button, ErrorText, Field, Input, Spinner, Textarea } from '@/components/ui';

interface Availability {
  company: string;
  host: string;
  durationMin: number;
  timezone: string;
  meetingLink: boolean;
  prefill: { name: string; email: string };
  upcoming: { start: string; end: string } | null;
  slots: string[];
}

/** Public booking page a lead opens from our reply. Times are shown in the visitor's own timezone. */
export default function BookPage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<Availability | null>(null);
  const [loadError, setLoadError] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);

  async function load() {
    try {
      const d = await api<Availability>(`/booking/${token}`);
      setData(d);
      setName((n) => n || d.prefill.name);
      setEmail((e) => e || d.prefill.email);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const days = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const s of data?.slots ?? []) {
      const key = new Date(s).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
      map.set(key, [...(map.get(key) ?? []), s]);
    }
    return [...map.entries()];
  }, [data]);
  const [day, setDay] = useState(0);
  const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const full = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

  async function book(e: FormEvent) {
    e.preventDefault();
    if (!picked) return;
    setBusy(true);
    setError('');
    try {
      await api(`/booking/${token}`, { method: 'POST', json: { start: picked, name, email, notes: notes || undefined } });
      setDone(picked);
    } catch (err) {
      setError((err as Error).message);
      setPicked(null);
      await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-10">
      <div className="mx-auto max-w-2xl">
        <div className="mb-6 flex items-center gap-2 text-sm font-semibold text-slate-700">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-600 text-white"><Sparkles size={16} /></span>
          Bizaffix
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          {loadError ? (
            <p className="text-slate-700">{loadError}</p>
          ) : !data ? (
            <Spinner />
          ) : done ? (
            <div className="py-6 text-center">
              <CalendarCheck size={40} className="mx-auto text-emerald-600" />
              <h1 className="mt-3 text-xl font-semibold">You&apos;re booked in</h1>
              <p className="mt-2 text-slate-600">{full(done)}</p>
              <p className="mt-1 text-sm text-slate-500">A calendar invite is on its way to {email}.</p>
            </div>
          ) : (
            <>
              <h1 className="text-xl font-semibold">Book a call with {data.host}</h1>
              <p className="mt-1 text-sm text-slate-500">For {data.company}</p>
              <div className="mt-3 flex flex-wrap gap-4 text-sm text-slate-600">
                <span className="flex items-center gap-1.5"><Clock size={16} /> {data.durationMin} minutes</span>
                <span className="flex items-center gap-1.5"><Video size={16} /> Video call</span>
              </div>
              {data.upcoming && (
                <p className="mt-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                  You already have a call on {full(data.upcoming.start)}. Picking a new time will move it.
                </p>
              )}

              {days.length === 0 ? (
                <p className="mt-6 text-slate-600">No free times right now. Please reply to the email and we&apos;ll find a time.</p>
              ) : (
                <>
                  <p className="mt-6 text-sm font-medium">Choose a day</p>
                  <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
                    {days.map(([label], i) => (
                      <button
                        key={label}
                        onClick={() => { setDay(i); setPicked(null); }}
                        className={clsx('whitespace-nowrap rounded-lg border px-3 py-2 text-sm', i === day ? 'border-brand-600 bg-brand-50 font-medium text-brand-700' : 'border-slate-200 hover:bg-slate-50')}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className="mt-5 text-sm font-medium">Choose a time <span className="font-normal text-slate-400">({tz})</span></p>
                  <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {days[day]?.[1].map((s) => (
                      <button
                        key={s}
                        onClick={() => setPicked(s)}
                        className={clsx('rounded-lg border px-2 py-2 text-sm tabular-nums', picked === s ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 hover:border-brand-300')}
                      >
                        {time(s)}
                      </button>
                    ))}
                  </div>
                </>
              )}

              {picked && (
                <form onSubmit={book} className="mt-6 space-y-3 border-t border-slate-100 pt-5">
                  <p className="text-sm text-slate-600">Booking <b>{full(picked)}</b></p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Your name"><Input required value={name} onChange={(e) => setName(e.target.value)} /></Field>
                    <Field label="Email"><Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
                  </div>
                  <Field label="Anything we should know? (optional)"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
                  <Button type="submit" disabled={busy} className="w-full sm:w-auto">{busy ? 'Booking…' : 'Confirm booking'}</Button>
                </form>
              )}
              <div className="mt-3"><ErrorText>{error}</ErrorText></div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
