'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api, setToken } from '@/lib/api';
import { Button, ErrorText, Field, Input } from '@/components/ui';
import { AuthShell } from './auth-shell';

export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');
    setBusy(true);
    const form = Object.fromEntries(new FormData(e.currentTarget));
    try {
      const { accessToken } = await api<{ accessToken: string }>(`/auth/${mode}`, { method: 'POST', json: form });
      setToken(accessToken);
      router.replace('/dashboard');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell subtitle={mode === 'login' ? 'Sign in to continue' : 'Create your workspace'}>
      {/* method="post" keeps credentials out of the URL if submitted before hydration */}
      <form onSubmit={onSubmit} method="post" className="space-y-4">
        {mode === 'register' && (
          <>
            <Field label="Your name">
              <Input name="name" required autoComplete="name" />
            </Field>
            <Field label="Organization">
              <Input name="organizationName" required defaultValue="Bizaffix" />
            </Field>
          </>
        )}
        <Field label="Email">
          <Input name="email" type="email" required autoComplete="email" />
        </Field>
        <Field label="Password" hint={mode === 'register' ? 'At least 8 characters' : undefined}>
          <Input name="password" type="password" required minLength={mode === 'register' ? 8 : 1} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
        </Field>
        {mode === 'login' && (
          <p className="-mt-2 text-right text-sm">
            <Link href="/forgot-password" className="font-medium text-brand-600">Forgot password?</Link>
          </p>
        )}
        <ErrorText>{error}</ErrorText>
        <Button type="submit" disabled={busy} className="w-full">
          {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
        </Button>
      </form>
      <p className="mt-6 text-center text-sm text-slate-500">
        {mode === 'login' ? (
          <>No account? <Link href="/register" className="font-medium text-brand-600">Create one</Link></>
        ) : (
          <>Already registered? <Link href="/login" className="font-medium text-brand-600">Sign in</Link></>
        )}
      </p>
    </AuthShell>
  );
}
