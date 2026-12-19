import { Batch } from './batches.js';
import { Git } from '../git.js';
import { Exec } from '../git.js';
import path from 'node:path';

export interface Verdict {
  ok: boolean;
  reasons: string[];
}

export async function verifyBatch({
  batch,
  git,
  worktreeDir,
  exec,
  testCommand,
  maxChangedLines = 80,
}: {
  batch: Batch;
  git: Git;
  worktreeDir: string;
  exec: Exec;
  testCommand: string;
  maxChangedLines?: number;
}): Promise<Verdict> {
  const reasons: string[] = [];

  // 1. Get changed files
  let changedFiles: string[];
  try {
    changedFiles = await git.changedFiles(worktreeDir);
  } catch (err: any) {
    reasons.push(`Failed to get changed files: ${err.message}`);
    return { ok: false, reasons };
  }

  if (changedFiles.length === 0) {
    reasons.push('No files changed');
    return { ok: false, reasons };
  }

  // 2. Check if any changed file is not batch.file
  const normalizedBatchFile = path.normalize(batch.file);
  for (const file of changedFiles) {
    const normalizedFile = path.normalize(file);
    if (normalizedFile !== normalizedBatchFile) {
      reasons.push(`Changed file ${file} is not batch file ${batch.file}`);
    }
  }

  // 3. Check diff stats (added + removed > maxChangedLines)
  try {
    const stats = await git.diffStats(worktreeDir);
    const totalLinesChanged = stats.added + stats.removed;
    if (totalLinesChanged > maxChangedLines) {
      reasons.push(`Total changed lines (${totalLinesChanged}) exceeds maxChangedLines (${maxChangedLines})`);
    }
  } catch (err: any) {
    reasons.push(`Failed to get diff stats: ${err.message}`);
  }

  // 3b. A change that only moves whitespace or line breaks fixes nothing (Sonar then counts the
  // untouched issue as new code). Reject it before the tests and the reviewer.
  try {
    if (await git.onlyWhitespaceChanged(worktreeDir)) {
      reasons.push('Only whitespace or line breaks changed; the flagged code is unchanged');
      return { ok: false, reasons };
    }
  } catch (err: any) {
    reasons.push(`Failed to check for a whitespace-only diff: ${err.message}`);
  }

  // 4. Run test command if specified
  if (testCommand && testCommand.trim().length > 0) {
    const parts = testCommand.trim().split(/\s+/);
    const cmd = parts[0];
    const args = parts.slice(1);

    try {
      const testRes = await exec(cmd, args, { cwd: worktreeDir });
      if (testRes.code !== 0) {
        reasons.push(`Test command failed with exit code ${testRes.code}: ${testRes.stderr || testRes.stdout}`);
      }
    } catch (err: any) {
      try {
        // Fallback: try running via shell if command not found directly
        const shellRes = await exec('sh', ['-c', testCommand], { cwd: worktreeDir });
        if (shellRes.code !== 0) {
          reasons.push(`Test command failed: ${err.message}`);
        }
      } catch (shellErr: any) {
        reasons.push(`Test command execution failed: ${err.message}`);
      }
    }
  }

  return {
    ok: reasons.length === 0,
    reasons,
  };
}
