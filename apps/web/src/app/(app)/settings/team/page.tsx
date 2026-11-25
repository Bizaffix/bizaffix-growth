'use client';

import { useState, type FormEvent } from 'react';
import useSWR from 'swr';
import { ROLES } from '@bizaffix/shared';
import { api, fetcher } from '@/lib/api';
import type { Me } from '@/lib/types';
import { Button, Card, ErrorText, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';

interface Member { id: string; role: string; user: { id: string; name: string; email: string; createdAt: string } }

const ROLE_HELP: Record<string, string> = {
  ADMIN: 'Everything, including team, integrations and deleting leads',
  SALES: 'Leads, audits, discovery and agents',
  VIEWER: 'Read-only access',
};

export default function TeamPage() {
  const { data: me } = useSWR<Me>('/auth/me', fetcher);
  const { data: members, mutate } = useSWR<Member[]>('/team', fetcher);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const isAdmin = me?.role === 'ADMIN';

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setError('');
    setDone('');
    try {
      await api('/team', { method: 'POST', json: Object.fromEntries(new FormData(form)) });
      setDone('Member added. Share the temporary password with them privately and ask them to change it.');
      form.reset();
      mutate();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function act(fn: () => Promise<unknown>) {
    setError('');
    try {
      await fn();
      mutate();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <PageHeader title="Team" description={me ? `People with access to ${me.organization.name}.` : undefined} />
      <ErrorText>{error}</ErrorText>
      <Card className="mt-4 overflow-x-auto">
        {!members ? (
          <div className="p-5"><Spinner /></div>
        ) : (
          <table className="w-full min-w-[560px] text-sm">
            <tbody className="divide-y divide-slate-100">
              {members.map((m) => (
                <tr key={m.id}>
                  <td className="px-5 py-3">
                    <p className="font-medium">{m.user.name}{m.user.id === me?.id && <span className="ml-2 text-xs text-slate-400">(you)</span>}</p>
                    <p className="text-xs text-slate-500">{m.user.email}</p>
                  </td>
                  <td className="px-3 py-3">
                    {isAdmin ? (
                      <Select aria-label="Role" value={m.role} onChange={(e) => act(() => api(`/team/${m.id}`, { method: 'PATCH', json: { role: e.target.value } }))} className="w-32">
                        {ROLES.map((r) => <option key={r} value={r}>{r.toLowerCase()}</option>)}
                      </Select>
                    ) : (
                      <span className="text-slate-600">{m.role.toLowerCase()}</span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-right">
                    {isAdmin && m.user.id !== me?.id && (
                      <button className="text-xs text-rose-600" onClick={() => confirm(`Remove ${m.user.name}?`) && act(() => api(`/team/${m.id}`, { method: 'DELETE' }))}>Remove</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {isAdmin && (
        <Card className="mt-6 p-6">
          <h2 className="mb-4 font-medium">Add a team member</h2>
          <form onSubmit={add} className="grid gap-4 sm:grid-cols-2">
            <Field label="Name"><Input name="name" required /></Field>
            <Field label="Email"><Input name="email" type="email" required /></Field>
            <Field label="Role">
              <Select name="role" defaultValue="SALES">
                {ROLES.map((r) => <option key={r} value={r}>{r.toLowerCase()} — {ROLE_HELP[r]}</option>)}
              </Select>
            </Field>
            <Field label="Temporary password" hint="At least 8 characters"><Input name="temporaryPassword" type="text" minLength={8} required autoComplete="off" /></Field>
            <div className="sm:col-span-2">
              {done && <p className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{done}</p>}
              <Button type="submit">Add member</Button>
            </div>
          </form>
        </Card>
      )}
    </>
  );
}
