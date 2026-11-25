import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AuditFinding } from '@bizaffix/shared';
import { compareAudits, comparisonHeadline } from './compare';

const f = (title: string, severity: AuditFinding['severity'], category: AuditFinding['category'] = 'seo'): AuditFinding => ({
  title,
  severity,
  category,
  detail: '',
  recommendation: `Fix ${title.toLowerCase()}`,
});

test('first check: no deltas, to-do from current issues', () => {
  const c = compareAudits({ id: 'a', overallScore: 70, scores: { seo: 60 }, findings: [f('Missing meta description', 'warning'), f('No alt text', 'info')], createdAt: new Date() }, null);
  assert.equal(c.scoreDelta, null);
  assert.deepEqual(c.newIssues, []);
  assert.deepEqual(c.todo, ['Missing meta description: Fix missing meta description']);
  assert.equal(c.counts.warning, 1);
});

test('daily check: new and fixed issues, score and category deltas, new issues first in to-do', () => {
  const prev = { id: 'p', overallScore: 80, scores: { seo: 90, performance: 70 }, findings: [f('Slow LCP', 'warning', 'performance'), f('Missing H1', 'critical')], createdAt: new Date() };
  const cur = { id: 'c', overallScore: 74, scores: { seo: 80, performance: 70 }, findings: [f('Slow LCP', 'warning', 'performance'), f('Broken links', 'critical', 'technical')], createdAt: new Date() };
  const c = compareAudits(cur, prev);
  assert.equal(c.scoreDelta, -6);
  assert.deepEqual(c.categoryDeltas, { seo: -10 });
  assert.deepEqual(c.newIssues.map((x) => x.title), ['Broken links']);
  assert.deepEqual(c.fixedIssues.map((x) => x.title), ['Missing H1']);
  assert.ok(c.todo[0].startsWith('NEW · Broken links'));
  assert.equal(c.todo.length, 2);
  const h = comparisonHeadline('bizaffix.com', c);
  assert.equal(h.title, 'bizaffix.com: 74/100 (▼6)');
  assert.ok(h.body.includes('1 new issue: Broken links'));
  assert.ok(h.body.includes('1 fixed'));
});
