import type { AuditCategory, AuditFinding, AuditScores, Severity } from '@bizaffix/shared';

export interface AuditSnapshot {
  id: string;
  overallScore: number | null;
  scores: AuditScores | null;
  findings: AuditFinding[] | null;
  /** AI "top priorities" from the audit summary, if any. */
  topPriorities?: string[];
  createdAt: Date;
}

export interface AuditComparison {
  previousAuditId: string | null;
  previousScore: number | null;
  score: number | null;
  /** Score change vs the previous check (null on the first check). */
  scoreDelta: number | null;
  categoryDeltas: Partial<Record<AuditCategory, number>>;
  newIssues: AuditFinding[];
  fixedIssues: AuditFinding[];
  /** Prioritized list of what to work on today. */
  todo: string[];
  counts: Record<Severity, number>;
}

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
const key = (f: AuditFinding) => `${f.category}|${f.title.trim().toLowerCase()}`;

/** Compares today's check of a website with the previous one. */
export function compareAudits(current: AuditSnapshot, previous: AuditSnapshot | null): AuditComparison {
  const cur = [...(current.findings ?? [])];
  const prev = previous?.findings ?? [];
  const prevKeys = new Set(prev.map(key));
  const curKeys = new Set(cur.map(key));

  const newIssues = previous ? cur.filter((f) => !prevKeys.has(key(f))) : [];
  const fixedIssues = previous ? prev.filter((f) => !curKeys.has(key(f))) : [];

  const categoryDeltas: Partial<Record<AuditCategory, number>> = {};
  if (previous?.scores && current.scores) {
    for (const [cat, v] of Object.entries(current.scores) as [AuditCategory, number | null][]) {
      const p = previous.scores[cat];
      if (v != null && p != null && v !== p) categoryDeltas[cat] = v - p;
    }
  }

  // Today's to-do: new problems first (most severe first), then remaining critical/warning issues, then AI priorities.
  const bySeverity = (a: AuditFinding, b: AuditFinding) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
  const todo: string[] = [];
  const seen = new Set<string>();
  const add = (f: AuditFinding, prefix = '') => {
    if (seen.has(key(f)) || f.severity === 'info') return;
    seen.add(key(f));
    todo.push(`${prefix}${f.title}: ${f.recommendation}`);
  };
  newIssues.slice().sort(bySeverity).forEach((f) => add(f, 'NEW · '));
  cur.slice().sort(bySeverity).forEach((f) => add(f));
  if (todo.length < 3) for (const p of current.topPriorities ?? []) if (todo.length < 5 && !todo.some((t) => t.startsWith(p.slice(0, 30)))) todo.push(p);

  const counts: Record<Severity, number> = { critical: 0, warning: 0, info: 0 };
  for (const f of cur) counts[f.severity]++;

  return {
    previousAuditId: previous?.id ?? null,
    previousScore: previous?.overallScore ?? null,
    score: current.overallScore,
    scoreDelta: previous?.overallScore != null && current.overallScore != null ? current.overallScore - previous.overallScore : null,
    categoryDeltas,
    newIssues,
    fixedIssues,
    todo: todo.slice(0, 7),
    counts,
  };
}

/** One-line summary for a notification. */
export function comparisonHeadline(siteName: string, c: AuditComparison): { title: string; body: string } {
  const delta = c.scoreDelta == null ? '' : c.scoreDelta > 0 ? ` (▲${c.scoreDelta})` : c.scoreDelta < 0 ? ` (▼${Math.abs(c.scoreDelta)})` : ' (no change)';
  const parts: string[] = [];
  if (c.newIssues.length) parts.push(`${c.newIssues.length} new issue${c.newIssues.length === 1 ? '' : 's'}: ${c.newIssues.slice(0, 2).map((f) => f.title).join('; ')}`);
  if (c.fixedIssues.length) parts.push(`${c.fixedIssues.length} fixed`);
  if (c.todo[0]) parts.push(`Top fix today: ${c.todo[0].replace(/^NEW · /, '')}`);
  return {
    title: `${siteName}: ${c.score ?? '—'}/100${delta}`,
    body: parts.join('. ') || 'No issues found. Nice work.',
  };
}
