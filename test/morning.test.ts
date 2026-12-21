import test from 'node:test';
import assert from 'node:assert';
import { collectMorningFacts, buildMorningReport, renderFacts, publishMorningReport } from '../src/crew/morning.js';

const now = new Date('2026-12-20T03:30:00Z');
const ledger: any[] = [
  { key: 'a', rule: 'typescript:S2871', file: 'src/a.ts', status: 'pr_opened', prNumber: 4, prUrl: 'https://x/pull/4', gate: 'OK', attempts: 1, updatedAt: '2026-12-19T20:00:00Z' },
  { key: 'b', rule: 'typescript:S7727', file: 'src/b.ts', status: 'rejected', reason: 'No test runs | line 5', attempts: 1, updatedAt: '2026-12-19T21:00:00Z' },
  { key: 'c', rule: 'typescript:S8786', file: 'src/c.ts', status: 'failed', reason: '429', attempts: 1, updatedAt: '2026-12-19T22:00:00Z' },
  { key: 'old', rule: 'r', file: 'f', status: 'pr_opened', prNumber: 1, attempts: 1, updatedAt: '2026-12-10T00:00:00Z' },
];
const runlog: any[] = [
  { ts: '2026-12-19T19:30:00Z', agent: 'crew', event: 'shift_started', detail: 'Night shift started' },
  { ts: '2026-12-19T19:30:01Z', agent: 'scout', event: 'issues_listed', detail: 'Found 17 open issues' },
  { ts: '2026-12-19T19:31:00Z', agent: 'fixer', event: 'fix_result', detail: JSON.stringify({ batchKey: 'typescript:S2871:src/a.ts:abc', status: 'succeeded', toolCalls: 7, costUsd: 0.0113 }) },
  { ts: '2026-12-19T19:32:00Z', agent: 'publisher', event: 'reject', detail: JSON.stringify({ batchKey: 'typescript:S7727:src/b.ts:def', reason: 'no test' }) },
  { ts: '2026-12-19T19:33:00Z', agent: 'publisher', event: 'publish', detail: JSON.stringify({ batchKey: 'typescript:S2871:src/a.ts:abc' }) },
  { ts: '2026-12-19T19:34:00Z', agent: 'tirion', event: 'quota_per_minute', detail: 'per-minute limit' },
  { ts: '2026-12-19T19:35:00Z', agent: 'crew', event: 'shift_ended', detail: JSON.stringify({ prsOpened: 1, rejected: 1, failed: 0 }) },
  { ts: '2026-12-20T01:30:00Z', agent: 'scout', event: 'issues_listed', detail: 'Found 16 open issues' },
  { ts: '2026-12-20T01:30:05Z', agent: 'verifier', event: 'gate_passed', detail: 'PR 4' },
  { ts: '2026-12-20T01:30:06Z', agent: 'scout', event: 'queue_empty', detail: 'No batch to try' },
  { ts: '2026-12-01T00:00:00Z', agent: 'crew', event: 'shift_started', detail: 'old' },
];

test('collectMorningFacts counts only the last 24 hours', () => {
  const f = collectMorningFacts(ledger, runlog, now);
  assert.strictEqual(f.runs, 1);
  assert.strictEqual(f.idleRuns, 1);
  assert.ok(renderFacts(f).includes('1 had nothing to try'));
  assert.strictEqual(f.issuesAtStart, 17);
  assert.strictEqual(f.issuesAtEnd, 16);
  assert.deepStrictEqual(f.prs.map((p) => [p.number, p.gate]), [[4, 'OK']]);
  assert.strictEqual(f.rejected.length, 1);
  assert.strictEqual(f.failed.length, 1);
  assert.strictEqual(f.tirion.toolCalls, 7);
  assert.strictEqual(f.tirion.costUsd, 0.0113);
  assert.strictEqual(f.quotaStops.length, 1);
  assert.ok(f.timeline.some((l) => l.includes('Tirion succeeded on typescript:S2871:src/a.ts (7 tool calls)')));
  assert.ok(f.timeline.some((l) => l.includes('shift ended: 1 PR, 1 rejected, 0 failed')));
  assert.ok(f.timeline.some((l) => l.includes('gate_passed: PR 4')));
  assert.ok(!f.timeline.some((l) => l.includes('shift_started')));
});

test('renderFacts escapes table pipes and handles an empty night', () => {
  const f = collectMorningFacts(ledger, runlog, now);
  const md = renderFacts(f);
  assert.ok(md.includes('[#4](https://x/pull/4)'));
  assert.ok(md.includes('No test runs \\| line 5'));
  const empty = renderFacts(collectMorningFacts([], [], now));
  assert.ok(empty.includes('No pull requests opened'));
  assert.ok(empty.includes('Nothing rejected.'));
  assert.ok(empty.includes('(no activity)'));
});

test('buildMorningReport uses the agent text, or a plain summary when the agent fails or is off', async () => {
  const f = collectMorningFacts(ledger, runlog, now);
  const agent = await buildMorningReport(f, async () => '# Night Crew Morning Report, 2026-12-20\n\n- TL;DR');
  assert.strictEqual(agent.byAgent, true);
  assert.ok(agent.markdown.startsWith('# Night Crew Morning Report, 2026-12-20\n\n- TL;DR'));
  assert.ok(agent.markdown.includes('Omega Reporter agent'));
  const failed = await buildMorningReport(f, async () => { throw new Error('429'); });
  assert.strictEqual(failed.byAgent, false);
  assert.ok(failed.markdown.includes('1 pull request(s) opened'));
  const off = await buildMorningReport(f, null);
  assert.ok(off.markdown.includes('did not run'));
});

test('publishMorningReport writes the file, opens an issue and logs; an issue error is logged, not thrown', async () => {
  const written: string[] = [];
  const events: string[] = [];
  const base = {
    ledgerEntries: ledger, runlogEntries: runlog, now, reporter: null,
    writeFile: (p: string) => { written.push(p); },
    log: (e: string, d: string) => { events.push(`${e} ${d}`); },
  };
  const ok = await publishMorningReport({ ...base, createIssue: async () => ({ url: 'https://x/issues/9' }) });
  assert.strictEqual(ok.issueUrl, 'https://x/issues/9');
  assert.deepStrictEqual(written, ['reports/morning-report-2026-12-20.md']);
  const bad = await publishMorningReport({ ...base, createIssue: async () => { throw new Error('403'); } });
  assert.strictEqual(bad.issueUrl, undefined);
  assert.ok(events.some((e) => e.startsWith('report_issue_error 403')));
  assert.strictEqual(events.filter((e) => e.startsWith('report_published')).length, 2);
});

test('collectMorningFacts separates runs started by hand and leaves out their rate-limit stops', () => {
  const now2 = new Date('2026-12-21T04:00:00Z');
  const log: any[] = [
    { ts: '2026-12-20T10:00:00Z', agent: 'crew', event: 'shift_started', detail: 'Night shift started (workflow_dispatch)' },
    { ts: '2026-12-20T10:01:00Z', agent: 'tirion', event: 'quota_stop', detail: 'test-run stop' },
    { ts: '2026-12-20T20:00:00Z', agent: 'crew', event: 'shift_started', detail: 'Night shift started (schedule)' },
    { ts: '2026-12-20T20:00:01Z', agent: 'scout', event: 'queue_empty', detail: 'nothing' },
  ];
  const led: any[] = [{ key: 'k', rule: 'r', file: 'f', status: 'pr_opened', prNumber: 9, attempts: 1, updatedAt: '2026-12-01T00:00:00Z' }];
  const f = collectMorningFacts(led, log, now2);
  assert.strictEqual(f.scheduledRuns, 1);
  assert.strictEqual(f.manualRuns, 1);
  assert.strictEqual(f.quotaStops.length, 0);
  assert.strictEqual(f.openCrewPrs, 1);
  const md = renderFacts(f);
  assert.ok(md.includes('1 scheduled, 1 started by hand for testing'));
  assert.ok(md.includes('1 crew PR(s) are waiting for review'));
  const idle = renderFacts(collectMorningFacts([], log.slice(2), now2));
  assert.ok(idle.startsWith('> The crew had nothing to do'));
});
