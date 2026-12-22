'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Button, ErrorText, Field, Input } from '@/components/ui';
import { AuthShell } from '../auth-shell';

export default function ForgotPasswordPage() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState('');

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');
    setBusy(true);
    const email = String(new FormData(e.currentTarget).get('email') ?? '');
    try {
      await api('/auth/forgot-password', { method: 'POST', json: { email } });
      setSent(email);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell subtitle="Reset your password">
      {sent ? (
        <div className="space-y-3 text-sm text-slate-600">
          <p>
            If an account exists for <span className="font-medium text-slate-900">{sent}</span>, we&apos;ve sent a link to choose a new password.
          </p>
          <p>The link is valid for 1 hour. Check your spam folder if it doesn&apos;t arrive in a few minutes.</p>
        </div>
      ) : (
        <form onSubmit={onSubmit} method="post" className="space-y-4">
          <p className="text-sm text-slate-600">Enter your account email and we&apos;ll send you a link to reset your password.</p>
          <Field label="Email">
            <Input name="email" type="email" required autoComplete="email" autoFocus />
          </Field>
          <ErrorText>{error}</ErrorText>
          <Button type="submit" disabled={busy} className="w-full">
            {busy ? 'Please wait…' : 'Send reset link'}
          </Button>
        </form>
      )}
      <p className="mt-6 text-center text-sm text-slate-500">
        <Link href="/login" className="font-medium text-brand-600">Back to sign in</Link>
      </p>
    </AuthShell>
  );
}
