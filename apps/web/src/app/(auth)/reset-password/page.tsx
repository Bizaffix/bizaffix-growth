'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, setToken } from '@/lib/api';
import { Button, ErrorText, Field, Input } from '@/components/ui';
import { AuthShell } from '../auth-shell';

function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // Read the token once and keep it in state, so it can be removed from the address bar.
  const [token] = useState(() => searchParams.get('token') ?? '');
  const [error, setError] = useState('');
  const [linkDead, setLinkDead] = useState(false);

  useEffect(() => {
    // Keep the token out of browser history and anything that sees the URL from here on.
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  }, []);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');
    setLinkDead(false);
    const form = new FormData(e.currentTarget);
    const password = String(form.get('password') ?? '');
    if (password !== String(form.get('confirm') ?? '')) {
      setError('The two passwords do not match');
      return;
    }
    setBusy(true);
    try {
      const { accessToken } = await api<{ accessToken: string | null }>('/auth/reset-password', {
        method: 'POST',
        json: { token, password },
      });
      if (accessToken) {
        setToken(accessToken);
        router.replace('/dashboard');
      } else {
        router.replace('/login');
      }
    } catch (err) {
      setError((err as Error).message);
      setLinkDead(err instanceof ApiError && err.status === 400);
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <div className="space-y-4 text-sm text-slate-600">
        <p>This reset link is incomplete. Please request a new one.</p>
        <Link href="/forgot-password" className="font-medium text-brand-600">Request a new link</Link>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} method="post" className="space-y-4">
      <Field label="New password" hint="At least 8 characters">
        <Input name="password" type="password" required minLength={8} maxLength={200} autoComplete="new-password" autoFocus />
      </Field>
      <Field label="Confirm new password">
        <Input name="confirm" type="password" required minLength={8} maxLength={200} autoComplete="new-password" />
      </Field>
      <ErrorText>{error}</ErrorText>
      {linkDead && (
        <p className="text-sm">
          <Link href="/forgot-password" className="font-medium text-brand-600">Request a new link</Link>
        </p>
      )}
      <Button type="submit" disabled={busy} className="w-full">
        {busy ? 'Please wait…' : 'Set new password'}
      </Button>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <AuthShell subtitle="Choose a new password">
      {/* useSearchParams needs a Suspense boundary in the App Router */}
      <Suspense fallback={null}>
        <ResetPasswordForm />
      </Suspense>
      <p className="mt-6 text-center text-sm text-slate-500">
        <Link href="/login" className="font-medium text-brand-600">Back to sign in</Link>
      </p>
    </AuthShell>
  );
}
