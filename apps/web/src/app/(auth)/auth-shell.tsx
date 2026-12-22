import type { ReactNode } from 'react';
import { Sparkles } from 'lucide-react';

/** Centered card used by every sign-in related page. */
export function AuthShell({ subtitle, children }: { subtitle: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-900 px-4">
      <div className="w-full max-w-sm rounded-2xl bg-white p-8 shadow-xl">
        <div className="mb-6 flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-white">
            <Sparkles size={18} />
          </div>
          <div>
            <p className="font-semibold">Bizaffix AI Growth</p>
            <p className="text-xs text-slate-500">{subtitle}</p>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}
