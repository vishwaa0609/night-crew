import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const execFileAsync = promisify(execFile);

export type Exec = (cmd: string, args: string[], opts: { cwd: string; timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr: string }>;

export class GitError extends Error {
  constructor(public command: string, public code: number, public stderr: string) {
    super(`Git command '${command}' failed with code ${code}: ${stderr}`);
    this.name = 'GitError';
  }
}

export const execFileExec: Exec = async (cmd, args, opts) => {
  try {
    const result = await execFileAsync(cmd, args, {
      cwd: opts.cwd,
      timeout: opts.timeoutMs,
      encoding: 'utf-8',
      maxBuffer: 10 * 1024 * 1024,
    });
    return {
      code: 0,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    };
  } catch (err: any) {
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? err.message ?? '',
    };
  }
};

export class Git {
  constructor(private exec: Exec = execFileExec, private repoDir: string = process.cwd()) {}

  async currentHead(): Promise<string> {
    const res = await this.run(['rev-parse', 'HEAD']);
    return res.stdout.trim();
  }

  async createWorktree(branch: string, dir: string, base: string = 'HEAD'): Promise<void> {
    await this.run(['worktree', 'add', '-B', branch, dir, base]);
  }

  async removeWorktree(dir: string): Promise<void> {
    await this.run(['worktree', 'remove', '--force', dir]);
  }

  /** Moves the branch back to `ref` and keeps every change staged (an agent's own commits become changes again). */
  async resetSoft(dir: string, ref: string): Promise<void> {
    await this.run(['reset', '--soft', ref], dir);
  }

  /** The uncommitted change as a unified diff (new files included), cut to `max` characters. */
  async diffText(dir: string, max = 8000): Promise<string> {
    await this.run(['add', '-A', '-N'], dir);
    const res = await this.run(['diff', 'HEAD'], dir);
    return res.stdout.length > max ? `${res.stdout.slice(0, max)}\n... (diff cut at ${max} characters)` : res.stdout;
  }

  /** True when the uncommitted changes are only whitespace or line breaks. */
  async onlyWhitespaceChanged(dir: string): Promise<boolean> {
    const res = await this.run(['diff', 'HEAD', '--ignore-all-space', '--ignore-blank-lines', '--numstat'], dir);
    return res.stdout.trim().length === 0;
  }

  /** Line numbers (in the new file) that the working-tree diff adds or changes in one file. */
  async changedLines(dir: string, file: string): Promise<number[]> {
    const res = await this.run(['diff', '-U0', 'HEAD', '--', file], dir);
    return parseAddedLines(res.stdout);
  }

  /**
   * Stage everything and write the change against `base` as a binary-safe patch file. Diff against the
   * base branch, not HEAD: Tirion sometimes commits its fix, and then HEAD already contains it.
   */
  async savePatch(dir: string, patchFile: string, base = 'HEAD'): Promise<void> {
    await this.run(['add', '-A'], dir);
    const res = await this.run(['diff', '--cached', '--binary', base], dir);
    fs.mkdirSync(path.dirname(patchFile), { recursive: true });
    fs.writeFileSync(patchFile, res.stdout, 'utf-8');
  }

  /** Apply a patch written by savePatch to a fresh worktree, staged. */
  async applyPatch(dir: string, patchFile: string): Promise<void> {
    await this.run(['apply', '--index', patchFile], dir);
  }

  async changedFiles(dir: string): Promise<string[]> {
    const diffRes = await this.exec('git', ['diff', '--name-only', 'HEAD'], { cwd: dir });
    if (diffRes.code !== 0) {
      throw new GitError('git diff --name-only HEAD', diffRes.code, diffRes.stderr);
    }
    const untrackedRes = await this.exec('git', ['ls-files', '--others', '--exclude-standard'], { cwd: dir });
    if (untrackedRes.code !== 0) {
      throw new GitError('git ls-files --others --exclude-standard', untrackedRes.code, untrackedRes.stderr);
    }

    const filesSet = new Set<string>();
    for (const line of diffRes.stdout.split('\n')) {
      const trimmed = line.trim();
      if (trimmed) filesSet.add(trimmed);
    }
    for (const line of untrackedRes.stdout.split('\n')) {
      const trimmed = line.trim();
      if (trimmed) filesSet.add(trimmed);
    }
    return Array.from(filesSet);
  }

  async diffStats(dir: string): Promise<{ files: number; added: number; removed: number }> {
    const res = await this.run(['diff', '--numstat', 'HEAD'], dir);
    let added = 0;
    let removed = 0;
    const fileSet = new Set<string>();

    for (const line of res.stdout.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+/);
      if (parts.length >= 3) {
        if (parts[0] !== '-') added += Number.parseInt(parts[0], 10) || 0;
        if (parts[1] !== '-') removed += Number.parseInt(parts[1], 10) || 0;
        fileSet.add(parts.slice(2).join(' '));
      }
    }
    return {
      files: fileSet.size,
      added,
      removed,
    };
  }

  async commitAll(dir: string, message: string): Promise<void> {
    await this.exec('git', ['add', '-A'], { cwd: dir });
    const commitRes = await this.exec('git', ['commit', '-m', message], { cwd: dir });
    if (commitRes.code !== 0) {
      throw new GitError(`git commit -m "${message}"`, commitRes.code, commitRes.stderr);
    }
  }

  async push(dir: string, branch: string): Promise<void> {
    const res = await this.exec('git', ['push', '-u', 'origin', branch, '--force-with-lease'], { cwd: dir });
    if (res.code !== 0) {
      throw new GitError(`git push -u origin ${branch} --force-with-lease`, res.code, res.stderr);
    }
  }

  async defaultBranch(): Promise<string> {
    try {
      const res = await this.run(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
      return res.stdout.trim().replace('origin/', '');
    } catch {
      const res = await this.run(['rev-parse', '--abbrev-ref', 'HEAD']);
      return res.stdout.trim();
    }
  }

  private async run(args: string[], customDir?: string): Promise<{ stdout: string; stderr: string }> {
    const cwd = customDir ?? this.repoDir;
    const res = await this.exec('git', args, { cwd });
    if (res.code !== 0) {
      throw new GitError(`git ${args.join(' ')}`, res.code, res.stderr);
    }
    return res;
  }
}

/** Parse `git diff -U0` hunks ("@@ -a,b +c,d @@") into the new-side line numbers they add. */
export function parseAddedLines(diff: string): number[] {
  const lines: number[] = [];
  for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) lines.push(start + i);
  }
  return lines;
}
