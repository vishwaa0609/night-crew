import { SonarIssue } from '../sonar/client.js';
import { batchKey } from '../state/ledger.js';

export interface Batch {
  key: string;
  rule: string;
  file: string;
  issues: SonarIssue[];
  /** Why the last attempt at this batch was rejected, passed to Tirion so it doesn't repeat it. */
  previousRejection?: string;
}

const SEVERITY_ORDER: Record<string, number> = {
  BLOCKER: 1,
  CRITICAL: 2,
  MAJOR: 3,
  MINOR: 4,
  INFO: 5,
};

export function planBatches(
  issues: SonarIssue[],
  {
    maxBatchSize = 5,
    maxBatches = 20,
    skip = (key: string) => false,
    tries = () => 0,
  }: {
    maxBatchSize?: number;
    maxBatches?: number;
    skip?: (key: string) => boolean;
    /** How often this batch, or another batch of its rule, was tried without a PR. Fewer tries go first. */
    tries?: (batch: Batch) => number;
  } = {}
): Batch[] {
  // Group issues by file then rule
  const groups = new Map<string, SonarIssue[]>();

  for (const issue of issues) {
    const file = issue.file;
    const rule = issue.rule;
    if (!file || !rule) continue;
    // The crew's token has no `workflow` scope, so GitHub refuses pushes that touch workflow files.
    if (isWorkflowFile(file)) continue;
    if (isExampleFile(file)) continue;
    const groupKey = `${file}::${rule}`;
    let list = groups.get(groupKey);
    if (!list) {
      list = [];
      groups.set(groupKey, list);
    }
    list.push(issue);
  }

  const rawBatches: Batch[] = [];

  for (const [groupKey, groupIssues] of groups.entries()) {
    const [file, rule] = groupKey.split('::');
    // Sort issues within group for deterministic hashing and splitting
    const sortedIssues = [...groupIssues].sort((a, b) => a.key.localeCompare(b.key));

    // Split into chunks of maxBatchSize
    for (let i = 0; i < sortedIssues.length; i += maxBatchSize) {
      const chunk = sortedIssues.slice(i, i + maxBatchSize);
      const issueKeys = chunk.map((iss) => iss.key);
      const key = batchKey(rule, file, issueKeys);

      if (skip(key)) {
        continue;
      }

      rawBatches.push({
        key,
        rule,
        file,
        issues: chunk,
      });
    }
  }

  // Source files first (test-file issues, such as a test with no assertion, are harder for Tirion and
  // fix no product code), then untried work before work that was tried and rejected (so one hard
  // issue doesn't use every run's single batch), then by severity of the highest severity issue, then by fewest issues.
  rawBatches.sort((a, b) => {
    const testA = isTestFile(a.file) ? 1 : 0;
    const testB = isTestFile(b.file) ? 1 : 0;
    if (testA !== testB) return testA - testB;
    const triesA = tries(a);
    const triesB = tries(b);
    if (triesA !== triesB) return triesA - triesB;
    const minSevA = Math.min(...a.issues.map((iss) => SEVERITY_ORDER[iss.severity?.toUpperCase()] || 99));
    const minSevB = Math.min(...b.issues.map((iss) => SEVERITY_ORDER[iss.severity?.toUpperCase()] || 99));

    if (minSevA !== minSevB) {
      return minSevA - minSevB;
    }
    if (a.issues.length !== b.issues.length) {
      return a.issues.length - b.issues.length;
    }
    return a.key.localeCompare(b.key);
  });

  return rawBatches.slice(0, maxBatches);
}

/** The flagged lines with a few lines around each, numbered, so Tirion can start editing without exploring. */
export function codeExcerpt(source: string, lines: number[], context = 6, maxLines = 80): string {
  const all = source.split('\n');
  const keep = new Set<number>();
  for (const l of lines) {
    for (let i = Math.max(1, l - context); i <= Math.min(all.length, l + context); i++) keep.add(i);
  }
  const sorted = [...keep].sort((a, b) => a - b).slice(0, maxLines);
  const out: string[] = [];
  let prev = 0;
  for (const n of sorted) {
    if (prev && n > prev + 1) out.push('...');
    out.push(`${String(n).padStart(4)}| ${all[n - 1]}`);
    prev = n;
  }
  return out.join('\n');
}

export function describeBatch(batch: Batch, source?: string): string {
  const issueLines = batch.issues
    .map((iss) => {
      const lineStr = iss.line !== undefined ? ` line ${iss.line}:` : '';
      return `- [${batch.rule}]${lineStr} ${iss.message}`;
    })
    .join('\n');

  return `Fix exactly these SonarQube issues in ${batch.file} with the smallest safe change. Do not change behaviour. Touch no other source file; you may add or edit a test file. If no existing test runs the lines you change, add a small test that does. Run the project's tests.
${issueLines}${excerptBlock(batch, source)}${batch.previousRejection ? `\nAn earlier attempt at this batch was rejected for this reason; do not repeat it: ${batch.previousRejection.slice(0, 500)}` : ''}`;
}

export function isWorkflowFile(file: string): boolean {
  return file.startsWith('.github/workflows/');
}

/**
 * Sample, example, docs-site and benchmark scripts are run by no test, so the coverage check can never pass a fix there
 * (class-validator's sample/ files took every batch for a night). The crew leaves them alone.
 */
export function isExampleFile(file: string): boolean {
  return /(^|\/)(samples?|examples?|demos?|site|docs?|benchmarks?|docker)\//.test(file);
}

/** A check failure that Tirion can fix in one more pass over its own change. */
export function isRepairable(reasons: string[]): boolean {
  return reasons.length > 0 && reasons.every((r) => /^No test runs changed line|^Test command failed with exit code|^Type check failed with exit code/.test(r));
}

/** Task for Tirion's second pass: its fix is still in the working tree; only the failed checks are to be fixed. */
export function describeRepair(batch: Batch, reasons: string[]): string {
  return `Your fix for ${batch.rule} in ${batch.file} is already in the working tree, but the checks rejected it:
${reasons.map((r) => `- ${r.slice(0, 600)}`).join('\n')}
Keep the fix. Fix only what the checks report. For missing coverage, the test must actually execute the listed lines: importing the module or checking that a plugin object exists is not enough. Call the function that contains those lines with a real input and assert on its result. If that function is not exported, add a named export for it (do not change its behaviour) so the test can call it. Put the test in the module's existing test file, usually in a __tests__ folder next to it, or create one there. Do not change other source files. Run the project's tests.`;
}

function excerptBlock(batch: Batch, source?: string): string {
  const lines = batch.issues.map((i) => i.line).filter((l): l is number => typeof l === 'number');
  if (!source || lines.length === 0) return '';
  return `\nThe flagged code in ${batch.file} (line numbers on the left; edit the file directly, no need to search for it):\n\`\`\`\n${codeExcerpt(source, lines)}\n\`\`\``;
}

export function isTestFile(file: string): boolean {
  return /(^|[\\/])(__tests__|tests?)[\\/]/.test(file) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(file);
}
