import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Exec } from '../git.js';

/** Istanbul's coverage-final.json entry for one file (the parts this check reads). */
interface FileCoverage {
  statementMap: Record<string, { start: { line: number }; end: { line: number } }>;
  s: Record<string, number>;
}

/**
 * Changed lines that hold code but that no test runs. Lines with no statement (comments, braces,
 * blank lines) are not counted. A line is covered when any statement on it ran at least once.
 */
export function uncoveredChangedLines(coverage: FileCoverage | undefined, changedLines: number[]): number[] {
  if (!coverage) return [...changedLines];
  const uncovered: number[] = [];
  for (const line of changedLines) {
    const onLine = Object.entries(coverage.statementMap).filter(
      ([, loc]) => loc.start.line <= line && line <= loc.end.line
    );
    if (onLine.length === 0) continue;
    if (!onLine.some(([id]) => (coverage.s[id] ?? 0) > 0)) uncovered.push(line);
  }
  return uncovered;
}

/** Find the entry for `file` in a coverage-final.json map, whose keys are absolute paths. */
export function findFileCoverage(map: Record<string, FileCoverage>, worktreeDir: string, file: string): FileCoverage | undefined {
  const wanted = path.resolve(worktreeDir, file);
  if (map[wanted]) return map[wanted];
  const key = Object.keys(map).find((k) => k.endsWith(path.sep + path.normalize(file)));
  return key ? map[key] : undefined;
}

/**
 * Run Jest with coverage for one source file and return the changed lines no test runs.
 * Returns null when coverage could not be measured (then the caller reports why).
 */
export async function jestUncoveredLines({
  exec,
  worktreeDir,
  file,
  changedLines,
}: {
  exec: Exec;
  worktreeDir: string;
  file: string;
  changedLines: number[];
}): Promise<{ uncovered: number[] } | { error: string }> {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-crew-cov-'));
  try {
    const res = await exec(
      'npx',
      [
        'jest',
        '--coverage',
        '--coverageReporters=json',
        `--coverageDirectory=${outDir}`,
        `--collectCoverageFrom=${file}`,
      ],
      { cwd: worktreeDir }
    );
    const reportPath = path.join(outDir, 'coverage-final.json');
    if (!fs.existsSync(reportPath)) {
      return { error: `Coverage run wrote no report (exit ${res.code}): ${(res.stderr || res.stdout).slice(0, 300)}` };
    }
    const map = JSON.parse(fs.readFileSync(reportPath, 'utf-8'));
    return { uncovered: uncoveredChangedLines(findFileCoverage(map, worktreeDir, file), changedLines) };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}
