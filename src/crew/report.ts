import { LedgerEntry } from '../state/ledger.js';
import { RunLogEntry } from '../state/runlog.js';

export interface NightSummary {
  counts: Record<string, number>;
  prList: number[];
  rejectedList: { pr: number; reason: string }[];
  totalCostUsd: number;
  firstTimestamp: string;
  lastTimestamp: string;
}

export function summarizeNight(
  ledgerEntries: LedgerEntry[],
  runlogEntries: RunLogEntry[],
  issuesBefore: number,
  issuesAfter: number
): NightSummary {
  const counts = ledgerEntries.reduce((acc, entry) => {
    acc[entry.status] = (acc[entry.status] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  const prList = ledgerEntries.filter((e) => e.status === 'pr_opened').map((e) => e.prNumber!);
  const rejectedList = ledgerEntries
    .filter((e) => e.status === 'rejected')
    .map((e) => ({ pr: e.prNumber || 0, reason: e.reason || 'unknown' }));

  const costs = runlogEntries
    .filter((e) => e.event === 'cost')
    .map((e) => Number.parseFloat(e.detail) || 0);
  const totalCostUsd = costs.reduce((a, b) => a + b, 0);

  const timestamps = runlogEntries.map((e) => new Date(e.ts).getTime()).sort((a, b) => a - b);
  const firstTimestamp = timestamps.length > 0 ? new Date(timestamps[0]).toISOString() : '';
  const lastTimestamp = timestamps.length > 0 ? new Date(timestamps[timestamps.length - 1]).toISOString() : '';

  return {
    counts,
    prList,
    rejectedList,
    totalCostUsd,
    firstTimestamp,
    lastTimestamp,
  };
}

export async function writeMorningReport(
  ctx: {
    reporter: (summary: NightSummary) => Promise<string>;
    writeFile: (path: string, content: string) => Promise<void>;
    createIssue: (title: string, body: string, labels: string[]) => Promise<void>;
    runlog: { append: (agent: string, event: string, detail: string) => void };
  },
  summary: NightSummary
): Promise<void> {
  const date = new Date().toISOString().split('T')[0];
  const reportPath = `reports/morning-report-${date}.md`;
  
  let reportContent: string;
  try {
    reportContent = await ctx.reporter(summary);
  } catch (err) {
    console.error('Failed to generate reporter report, using fallback');
    reportContent = fallbackReport(summary);
  }

  await ctx.writeFile(reportPath, reportContent);
  await ctx.createIssue(`Night Crew Morning Report ${date}`, reportContent, ['morning-report']);
  ctx.runlog.append('reporter', 'report_published', reportPath);
}

export function fallbackReport(summary: NightSummary): string {
  return `# Night Crew Morning Report
- **Counts**: ${JSON.stringify(summary.counts)}
- **PRs Opened**: ${summary.prList.join(', ')}
- **Rejected**: ${summary.rejectedList.map((r) => `${r.pr}: ${r.reason}`).join(', ')}
- **Total Cost**: $${summary.totalCostUsd.toFixed(2)}
- **First Activity**: ${summary.firstTimestamp}
- **Last Activity**: ${summary.lastTimestamp}
`;
}
