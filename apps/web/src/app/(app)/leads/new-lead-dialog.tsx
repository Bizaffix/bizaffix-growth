'use client';

import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { LEAD_PRIORITIES } from '@bizaffix/shared';
import { api, ApiError } from '@/lib/api';
import type { Lead } from '@/lib/types';
import { Button, ErrorText, Field, Input, Select, Textarea } from '@/components/ui';

export function NewLeadDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (lead: Lead) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const payload = {
      company: {
        name: f.companyName,
        website: f.website,
        industry: f.industry,
        country: f.country,
        city: f.city,
        phone: f.phone,
      },
      contact: f.contactName ? { name: f.contactName, title: f.contactTitle, email: f.contactEmail, phone: f.contactPhone } : undefined,
      priority: f.priority,
      dealValue: f.dealValue ? Number(f.dealValue) : undefined,
      interestedService: f.interestedService,
      notes: f.notes || undefined,
    };
    try {
      onCreated(await api<Lead>('/leads', { method: 'POST', json: payload }));
    } catch (err) {
      const body = err instanceof ApiError ? (err.body as { issues?: { path: string; message: string }[] }) : null;
      setError(body?.issues?.map((i) => `${i.path}: ${i.message}`).join(', ') || (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 sm:p-10" onClick={onClose}>
      <div className="w-full max-w-2xl rounded-2xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h2 className="font-semibold">New lead</h2>
          <button onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-700">
            <X size={20} />
          </button>
        </div>
        <form onSubmit={submit} className="space-y-6 p-6">
          <section className="grid gap-4 sm:grid-cols-2">
            <p className="text-sm font-medium text-slate-500 sm:col-span-2">Company</p>
            <Field label="Company name *"><Input name="companyName" required /></Field>
            <Field label="Website" hint="Used to prevent duplicate leads"><Input name="website" placeholder="example.com" /></Field>
            <Field label="Industry"><Input name="industry" placeholder="Healthcare" /></Field>
            <Field label="Phone"><Input name="phone" /></Field>
            <Field label="Country"><Input name="country" /></Field>
            <Field label="City"><Input name="city" /></Field>
          </section>
          <section className="grid gap-4 sm:grid-cols-2">
            <p className="text-sm font-medium text-slate-500 sm:col-span-2">Primary contact (optional)</p>
            <Field label="Name"><Input name="contactName" /></Field>
            <Field label="Title"><Input name="contactTitle" /></Field>
            <Field label="Business email"><Input name="contactEmail" type="email" /></Field>
            <Field label="Phone"><Input name="contactPhone" /></Field>
          </section>
          <section className="grid gap-4 sm:grid-cols-3">
            <p className="text-sm font-medium text-slate-500 sm:col-span-3">Deal</p>
            <Field label="Priority">
              <Select name="priority" defaultValue="MEDIUM">
                {LEAD_PRIORITIES.map((p) => <option key={p} value={p}>{p.toLowerCase()}</option>)}
              </Select>
            </Field>
            <Field label="Estimated value (USD)"><Input name="dealValue" type="number" min={0} step="100" /></Field>
            <Field label="Interested service"><Input name="interestedService" placeholder="AI development" /></Field>
            <div className="sm:col-span-3">
              <Field label="Notes"><Textarea name="notes" rows={3} /></Field>
            </div>
          </section>
          <ErrorText>{error}</ErrorText>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Create lead'}</Button>
          </div>
        </form>
      </div>
    </div>
  );
}
