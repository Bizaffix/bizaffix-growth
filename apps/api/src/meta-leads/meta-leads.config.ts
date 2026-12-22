/**
 * Meta Lead Ads settings (Facebook + Instagram lead forms), read from the environment.
 * One Facebook Page maps to one organization: META_PAGE_ID -> META_ORGANIZATION_ID.
 */
export interface MetaLeadsConfig {
  verifyToken: string;
  appSecret: string;
  pageAccessToken: string;
  pageId: string;
  organizationId: string;
  /** Optional: new leads with an email are added to this outreach sequence (first email still waits for approval). */
  sequenceId: string | null;
  apiVersion: string;
  /** Graph API base URL. Only overridden in tests (a local stub). */
  graphBaseUrl: string;
  webhookUrl: string;
  /** Names of required variables that are still empty. */
  missing: string[];
  ready: boolean;
}

const env = (k: string) => (process.env[k] ?? '').trim();

const REQUIRED = ['META_VERIFY_TOKEN', 'META_APP_SECRET', 'META_PAGE_ACCESS_TOKEN', 'META_PAGE_ID', 'META_ORGANIZATION_ID'] as const;

export function metaLeadsConfig(): MetaLeadsConfig {
  const missing = REQUIRED.filter((k) => !env(k));
  const publicApiUrl = (env('PUBLIC_API_URL') || `http://localhost:${process.env.API_PORT ?? 4000}/api`).replace(/\/$/, '');
  return {
    verifyToken: env('META_VERIFY_TOKEN'),
    appSecret: env('META_APP_SECRET'),
    pageAccessToken: env('META_PAGE_ACCESS_TOKEN'),
    pageId: env('META_PAGE_ID'),
    organizationId: env('META_ORGANIZATION_ID'),
    sequenceId: env('META_SEQUENCE_ID') || null,
    apiVersion: env('META_GRAPH_API_VERSION') || 'v23.0',
    graphBaseUrl: (env('META_GRAPH_BASE_URL') || 'https://graph.facebook.com').replace(/\/$/, ''),
    webhookUrl: `${publicApiUrl}/integrations/meta/webhook`,
    missing: [...missing],
    ready: missing.length === 0,
  };
}
