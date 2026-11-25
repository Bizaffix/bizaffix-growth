import { z } from 'zod';
import { AuditAiSummary, AUDIT_CATEGORY_LABELS, AuditCategory } from '@bizaffix/shared';
import { LlmService } from '../llm/llm.service';
import { AnalysisResult } from './checks/analyzer';

const SummarySchema = z.object({
  executiveSummary: z.string().describe('3-5 sentences for a non-technical business owner'),
  topPriorities: z.array(z.string()).describe('The 3-5 most impactful fixes, most important first'),
  outreachHook: z
    .string()
    .describe('One or two friendly sentences a sales rep could use to open a conversation about the most valuable finding'),
});

const SYSTEM = `You are the Website Audit Agent for Bizaffix, a web, AI and digital-growth agency.
You turn automated website audit results into a short, accurate report for a business owner.
Rules:
- Only mention issues that appear in the findings provided. Never invent metrics or problems.
- Plain business language; explain impact (lost leads, rankings, trust), not jargon.
- Be honest and constructive, not alarmist or salesy.`;

export async function generateAiSummary(llm: LlmService, url: string, a: AnalysisResult): Promise<AuditAiSummary> {
  if (!llm.enabled) return ruleBasedSummary(url, a);

  const prompt = `Website: ${url}
Overall score: ${a.overallScore}/100
Category scores: ${JSON.stringify(a.scores)}
Key facts: ${JSON.stringify(a.facts)}
Findings (most severe first):
${a.findings.map((f) => `- [${f.severity}] (${f.category}) ${f.title}: ${f.detail}`).join('\n')}
Services Bizaffix could offer: ${a.recommendedServices.map((s) => s.name).join(', ') || 'none'}

Write the executive summary, top priorities and an outreach hook.`;

  return llm.structured({ system: SYSTEM, prompt, schema: SummarySchema, effort: 'low', maxTokens: 4000 });
}

/** Deterministic summary used when no LLM is configured (or the LLM call fails). */
export function ruleBasedSummary(url: string, a: AnalysisResult): AuditAiSummary {
  const host = new URL(url).hostname.replace(/^www\./, '');
  const critical = a.findings.filter((f) => f.severity === 'critical');
  const scored = Object.entries(a.scores).filter(([, v]) => v != null) as [AuditCategory, number][];
  const weakest = scored.sort((x, y) => x[1] - y[1]).slice(0, 2).map(([c]) => AUDIT_CATEGORY_LABELS[c]);
  const rating = a.overallScore >= 85 ? 'in good shape' : a.overallScore >= 65 ? 'solid but has room to improve' : 'held back by several issues';

  return {
    executiveSummary:
      `${host} scored ${a.overallScore}/100 and is ${rating}. ` +
      `We found ${critical.length} critical and ${a.findings.length - critical.length} other issues. ` +
      (weakest.length ? `The weakest areas are ${weakest.join(' and ')}.` : ''),
    topPriorities: a.findings.slice(0, 5).map((f) => `${f.title} — ${f.recommendation}`),
    outreachHook: a.findings[0]
      ? `We ran a quick check on ${host} and noticed: ${a.findings[0].title.toLowerCase()}. Happy to share the full report.`
      : `We ran a quick check on ${host} — it's in good shape. Happy to share a few ideas to grow leads further.`,
  };
}
