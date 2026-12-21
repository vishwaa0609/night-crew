import { LedgerEntry } from '../state/ledger.js';
import { RunLogEntry } from '../state/runlog.js';

export interface MorningFacts {
  date: string;
  windowStart: string;
  windowEnd: string;
  runs: number;
  /** Shifts started by the schedule (unattended), and by hand (tests). Older log lines count as scheduled. */
  scheduledRuns?: number;
  manualRuns?: number;
  /** Crew PRs still open (all time): Sonar's issue count only drops once they are merged. */
  openCrewPrs?: number;
  /** Shifts that found no batch to try (every issue has a PR or is resting). */
  idleRuns?: number;
  issuesAtStart?: number;
  issuesAtEnd?: number;
  prs: { number: number; url?: string; rule: string; file: string; gate: string }[];
  rejected: { rule: string; file: string; reason: string }[];
  failed: { rule: string; file: string; reason: string }[];
  quotaStops: string[];
  tirion: { runs: number; toolCalls: number; costUsd: number };
  timeline: string[];
}

const TIMELINE_EVENTS = new Set([
  'shift_started',
  'fix_result',
  'reject',
  'publish',
  'publish_error',
  'gate_passed',
  'gate_failed',
  'quota_stop',
  'quota_per_minute',
  'quota_stopped',
  'shift_ended',
]);

function issueCount(detail: string): number | undefined {
  const m = /(\d+)/.exec(detail);
  return m ? Number(m[1]) : undefined;
}

function short(text: string | undefined, max = 160): string {
  const oneLine = (text ?? '').replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

function batchName(key: string | undefined): string {
  return (key ?? '').split(':').slice(0, 3).join(':');
}

function describeEvent(e: RunLogEntry): string {
  let d: any;
  try {
    d = JSON.parse(e.detail);
  } catch {
    return `${e.event}: ${short(e.detail, 100)}`;
  }
  switch (e.event) {
    case 'fix_result':
      return `Tirion ${d.status} on ${batchName(d.batchKey)} (${d.toolCalls ?? 0} tool calls)`;
    case 'reject':
      return `rejected ${batchName(d.batchKey)}: ${short(d.reason, 100)}`;
    case 'publish':
      return `publishing ${batchName(d.batchKey)}`;
    case 'shift_ended':
      return `shift ended: ${d.prsOpened ?? 0} PR, ${d.rejected ?? 0} rejected, ${d.failed ?? 0} failed`;
    default:
      return `${e.event}: ${short(e.detail, 100)}`;
  }
}

/** Shift start lines, and end lines of shifts that did nothing, only add noise to the timeline. */
function isIdleShiftLine(e: RunLogEntry): boolean {
  if (e.event === 'shift_started') return true;
  if (e.event !== 'shift_ended') return false;
  const d = parseJson(e.detail);
  return !d.batchesAttempted && !d.prsOpened && !d.rejected && !d.failed;
}

function timelineLine(e: RunLogEntry): string {
  return `${e.ts.slice(11, 16)} UTC ${e.agent}: ${describeEvent(e)}`;
}

function parseJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/** Facts for the last `hours` hours, computed from the ledger and run log only (nothing invented). */
export function collectMorningFacts(
  ledger: LedgerEntry[],
  runlog: RunLogEntry[],
  now: Date,
  hours = 24
): MorningFacts {
  const start = new Date(now.getTime() - hours * 3600 * 1000);
  const inWindow = (ts: string | undefined) => !!ts && new Date(ts) >= start && new Date(ts) <= now;
  // Tag each event with what started its shift; rate-limit stops in runs started by hand (tests)
  // are not the night's and are left out.
  let trigger = 'schedule';
  const manualTs = new Set<string>();
  for (const e of runlog) {
    if (e.event === 'shift_started') trigger = /\((workflow_dispatch|local)\)/.test(e.detail) ? 'manual' : 'schedule';
    if (trigger === 'manual') manualTs.add(`${e.ts}|${e.event}`);
  }
  const isManual = (e: RunLogEntry) => manualTs.has(`${e.ts}|${e.event}`);
  const log = runlog.filter((e) => inWindow(e.ts));
  const entries = ledger.filter((e) => inWindow(e.updatedAt));

  const listed = log.filter((e) => e.event === 'issues_listed').map((e) => issueCount(e.detail));
  const fixes = log.filter((e) => e.event === 'fix_result').map((e) => parseJson(e.detail));
  const costUsd = fixes.reduce((n, f) => n + (Number(f.costUsd) || 0), 0);

  return {
    date: now.toISOString().slice(0, 10),
    windowStart: start.toISOString(),
    windowEnd: now.toISOString(),
    runs: log.filter((e) => e.event === 'shift_started').length,
    scheduledRuns: log.filter((e) => e.event === 'shift_started' && !isManual(e)).length,
    manualRuns: log.filter((e) => e.event === 'shift_started' && isManual(e)).length,
    openCrewPrs: ledger.filter((e) => e.status === 'pr_opened' && e.prNumber).length,
    idleRuns: log.filter((e) => e.event === 'queue_empty').length,
    issuesAtStart: listed[0],
    issuesAtEnd: listed.at(-1),
    prs: entries
      .filter((e) => e.status === 'pr_opened' && e.prNumber)
      .map((e) => ({ number: e.prNumber!, url: e.prUrl, rule: e.rule, file: e.file, gate: e.gate ?? 'pending' })),
    rejected: entries
      .filter((e) => e.status === 'rejected')
      .map((e) => ({ rule: e.rule, file: e.file, reason: short(e.reason) })),
    failed: entries
      .filter((e) => e.status === 'failed')
      .map((e) => ({ rule: e.rule, file: e.file, reason: short(e.reason) })),
    quotaStops: log
      .filter((e) => (e.event === 'quota_stop' || e.event === 'quota_per_minute' || e.event === 'quota_marker') && !isManual(e))
      .map((e) => `${e.ts.slice(11, 16)} UTC ${short(e.detail, 120)}`),
    tirion: {
      runs: fixes.length,
      toolCalls: fixes.reduce((n, f) => n + (Number(f.toolCalls) || 0), 0),
      costUsd: Math.round(costUsd * 10000) / 10000,
    },
    timeline: log.filter((e) => TIMELINE_EVENTS.has(e.event) && !isIdleShiftLine(e)).slice(-25).map(timelineLine),
  };
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|');
}

function listOr(items: { rule: string; file: string; reason: string }[], empty: string): string[] {
  if (items.length === 0) return [empty];
  return items.map((r) => `- \`${r.rule}\` in \`${r.file}\`: ${cell(r.reason)}`);
}

/** The factual part of the report, built by code so the numbers are always right. */
export function renderFacts(f: MorningFacts): string {
  const out: string[] = [];
  if (f.runs > 0 && f.idleRuns === f.runs) {
    out.push('> The crew had nothing to do in this window: every open issue already has a PR or is resting after 3 tries.', '');
  }
  out.push(`## Pull requests (${f.prs.length})`);
  if (f.prs.length === 0) {
    out.push('No pull requests opened in this window.');
  } else {
    out.push('| PR | Rule | File | Quality gate |', '| --- | --- | --- | --- |');
    for (const p of f.prs) {
      const link = p.url ? `[#${p.number}](${p.url})` : `#${p.number}`;
      out.push(`| ${link} | \`${p.rule}\` | \`${p.file}\` | ${p.gate} |`);
    }
  }
  out.push('', `## Rejected and why (${f.rejected.length})`, ...listOr(f.rejected, 'Nothing rejected.'));
  out.push('', `## Failed, to retry (${f.failed.length})`, ...listOr(f.failed, 'Nothing failed.'));
  out.push(
    '',
    '## Numbers',
    `- Shifts run: ${f.runs}${f.manualRuns ? ` (${f.scheduledRuns} scheduled, ${f.manualRuns} started by hand for testing)` : ''}${f.idleRuns ? `; ${f.idleRuns} had nothing to try (every issue has a PR or is resting)` : ''}`,
    `- Open Sonar issues: ${f.issuesAtStart ?? '?'} at the start, ${f.issuesAtEnd ?? '?'} at the end. The count only drops when a crew PR is merged${f.openCrewPrs ? `; ${f.openCrewPrs} crew PR(s) are waiting for review` : ''}.`,
    `- Tirion: ${f.tirion.runs} fixes attempted, ${f.tirion.toolCalls} tool calls, $${f.tirion.costUsd.toFixed(4)} at list price (free tier)`,
    `- Rate-limit stops in scheduled runs: ${f.quotaStops.length ? f.quotaStops.join('; ') : 'none'}`
  );
  out.push('', '## Timeline', '```', ...(f.timeline.length ? f.timeline : ['(no activity)']), '```');
  return out.join('\n');
}

export function fallbackSummary(f: MorningFacts): string {
  return `Night Crew ran ${f.runs} shift(s): ${f.prs.length} pull request(s) opened, ${f.rejected.length} fix(es) rejected, ${f.failed.length} left to retry.`;
}

/**
 * The Reporter agent writes the title, TL;DR and what to review first; the facts below it come
 * from code. If the agent can't run (quota spent, provider error), a plain summary takes its place.
 */
export async function buildMorningReport(
  facts: MorningFacts,
  reporter: ((factsJson: string) => Promise<string>) | null
): Promise<{ markdown: string; byAgent: boolean }> {
  let narrative = '';
  if (reporter) {
    try {
      narrative = (await reporter(JSON.stringify(facts))).trim();
    } catch {
      narrative = '';
    }
  }
  const byAgent = narrative.length > 0;
  if (!byAgent) narrative = `# Night Crew Morning Report, ${facts.date}\n\n${fallbackSummary(facts)}`;
  const source = byAgent
    ? 'Summary written by the Omega Reporter agent; the sections below are computed from the ledger and run log.'
    : 'The Reporter agent did not run; every section is computed from the ledger and run log.';
  const footer = `\n\n---\n_Window: ${facts.windowStart} to ${facts.windowEnd}. ${source}_`;
  return { markdown: `${narrative}\n\n${renderFacts(facts)}${footer}\n`, byAgent };
}

export interface PublishDeps {
  ledgerEntries: LedgerEntry[];
  runlogEntries: RunLogEntry[];
  now: Date;
  /** Null when the model must not be called (quota already spent today). */
  reporter: ((factsJson: string) => Promise<string>) | null;
  writeFile: (relPath: string, content: string) => void;
  createIssue: (title: string, body: string, labels: string[]) => Promise<{ url: string }>;
  log: (event: string, detail: string) => void;
}

/** Write the report to reports/ and open it as an issue on the target repository. */
export async function publishMorningReport(deps: PublishDeps): Promise<{ path: string; byAgent: boolean; issueUrl?: string }> {
  const facts = collectMorningFacts(deps.ledgerEntries, deps.runlogEntries, deps.now);
  const { markdown, byAgent } = await buildMorningReport(facts, deps.reporter);
  const relPath = `reports/morning-report-${facts.date}.md`;
  deps.writeFile(relPath, markdown);
  let issueUrl: string | undefined;
  try {
    const title = `Night Crew Morning Report ${facts.date}: ${facts.prs.length} PR(s), ${facts.rejected.length} rejected`;
    issueUrl = (await deps.createIssue(title, markdown, ['morning-report'])).url;
  } catch (err: any) {
    deps.log('report_issue_error', short(err?.message ?? String(err), 300));
  }
  deps.log('report_published', JSON.stringify({ path: relPath, byAgent, issueUrl }));
  return { path: relPath, byAgent, issueUrl };
}
