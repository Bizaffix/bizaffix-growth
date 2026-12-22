import { Injectable } from '@nestjs/common';
import { metaLeadsConfig } from './meta-leads.config';
import type { MetaLeadData } from './meta-leads.utils';

export class MetaGraphError extends Error {}

/** Reads a submitted lead from the Graph API (needs a Page access token with leads_retrieval). */
@Injectable()
export class MetaGraphClient {
  async getLead(leadgenId: string): Promise<MetaLeadData> {
    const cfg = metaLeadsConfig();
    const url = `${cfg.graphBaseUrl}/${cfg.apiVersion}/${encodeURIComponent(leadgenId)}?fields=id,created_time,form_id,ad_id,platform,field_data`;
    let res: Response;
    try {
      res = await fetch(url, { headers: { authorization: `Bearer ${cfg.pageAccessToken}` }, signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      throw new MetaGraphError(`Graph API request failed: ${(e as Error).message}`);
    }
    const json = (await res.json().catch(() => ({}))) as MetaLeadData & { error?: { message?: string; code?: number } };
    if (!res.ok || !json.id) {
      throw new MetaGraphError(`Graph API ${res.status}: ${json.error?.message ?? 'unknown error'}`);
    }
    return json;
  }
}
