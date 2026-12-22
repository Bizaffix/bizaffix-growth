'use client';

import Link from 'next/link';
import { useState } from 'react';
import useSWR from 'swr';
import { Check, Copy } from 'lucide-react';
import { fetcher } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { Badge, Button, Card } from '@/components/ui';

interface MetaLeadsStatus {
  configured: boolean;
  linkedToThisOrganization: boolean;
  missing: string[];
  organizationId: string;
  webhookUrl: string;
  pageId: string | null;
  sequence: { id: string; name: string | null; status: string } | null;
  received: { imported: number; merged: number; failed: number; last7Days: number; lastReceivedAt: string | null };
  recent: { id: string; platform: string; merged: boolean; createdAt: string; leadId: string | null; company: string | null }[];
}

/** Setup and status of the Meta Lead Ads source (Facebook + Instagram lead forms). */
export function MetaLeadsCard() {
  const { data: s, error } = useSWR<MetaLeadsStatus>('/integrations/meta/status', fetcher, { refreshInterval: 60_000 });
  const [copied, setCopied] = useState(false);
  if (error || !s) return null;

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the URL can still be selected by hand */
    }
  }

  const live = s.configured && s.linkedToThisOrganization;
  const total = s.received.imported + s.received.merged;

  return (
    <Card className="mt-6">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-5 py-4">
        <h2 className="mr-auto font-medium">Facebook &amp; Instagram lead forms</h2>
        {live ? (
          <Badge className="bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200">Connected</Badge>
        ) : (
          <Badge className="bg-slate-100 text-slate-600">Not connected</Badge>
        )}
      </div>

      <div className="space-y-4 px-5 py-4 text-sm">
        <p className="text-slate-600">
          People who fill in a lead form on your Facebook or Instagram ads (Meta Lead Ads) are added to the CRM automatically, then researched and scored like any other lead.
        </p>

        {!s.configured && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-amber-800">
            Still to set in the API environment:{' '}
            {s.missing.map((m, i) => (
              <span key={m}>{i > 0 && ', '}<code className="font-mono text-xs">{m}</code></span>
            ))}
            . This organization&apos;s id for <code className="font-mono text-xs">META_ORGANIZATION_ID</code> is{' '}
            <code className="font-mono text-xs">{s.organizationId}</code>. The steps are in the README under &quot;Meta Lead Ads&quot;.
          </div>
        )}
        {s.configured && !s.linkedToThisOrganization && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-amber-800">
            Meta Lead Ads is connected to a different organization (<code className="font-mono text-xs">META_ORGANIZATION_ID</code>), so leads will not appear here.
          </div>
        )}

        <div>
          <p className="mb-1.5 text-xs font-medium text-slate-500">Webhook URL (paste into your Meta app → Webhooks → Page → Callback URL)</p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-700">{s.webhookUrl}</code>
            <Button variant="secondary" onClick={() => copy(s.webhookUrl)} aria-label="Copy webhook URL">
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <p className="mt-1.5 text-xs text-slate-500">
            Verify token: the value of <code className="font-mono">META_VERIFY_TOKEN</code>. Subscribe the page to the <code className="font-mono">leadgen</code> field.
            {/^https?:\/\/(localhost|127\.)/.test(s.webhookUrl) && ' Meta can only reach a public HTTPS address, so set PUBLIC_API_URL in production.'}
          </p>
        </div>

        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Leads received" value={total} />
          <Stat label="Last 7 days" value={s.received.last7Days} />
          <Stat label="Added to an existing lead" value={s.received.merged} />
          <Stat label="Could not be imported" value={s.received.failed} warn={s.received.failed > 0} />
        </dl>

        <p className="text-xs text-slate-500">
          {s.received.lastReceivedAt ? `Last lead ${timeAgo(s.received.lastReceivedAt)}.` : 'No leads received yet.'}{' '}
          {live && (s.sequence
            ? s.sequence.status === 'NOT_FOUND'
              ? 'META_SEQUENCE_ID does not match a sequence in this organization, so leads are not added to outreach.'
              : `New leads with an email are added to the sequence "${s.sequence.name}"; the first email still waits for your approval.`
            : 'Set META_SEQUENCE_ID to add new leads to an outreach sequence (first emails still wait for approval).')}
        </p>

        {s.recent.length > 0 && (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-100">
            {s.recent.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-3 py-2">
                <span className="rounded bg-slate-100 px-1.5 text-[11px] text-slate-500">{r.platform === 'instagram' ? 'Instagram' : 'Facebook'}</span>
                {r.leadId ? <Link href={`/leads/${r.leadId}`} className="flex-1 truncate font-medium text-brand-600">{r.company ?? 'Lead'}</Link> : <span className="flex-1 truncate">{r.company ?? 'Lead'}</span>}
                {r.merged && <span className="text-xs text-slate-400">existing lead</span>}
                <span className="text-xs text-slate-500">{timeAgo(r.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function Stat({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className="rounded-lg border border-slate-100 px-3 py-2">
      <dd className={`text-lg font-semibold ${warn ? 'text-rose-600' : ''}`}>{value}</dd>
      <dt className="text-[11px] text-slate-500">{label}</dt>
    </div>
  );
}
