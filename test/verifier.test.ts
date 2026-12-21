import test from 'node:test';
import assert from 'node:assert';
import { verifyBatch } from '../src/crew/verifier.js';
import { Git, Exec } from '../src/git.js';
import { Batch } from '../src/crew/batches.js';

const batch: Batch = {
  key: 'r1:src/target.ts:111122223333',
  rule: 'r1',
  file: 'src/target.ts',
  issues: [{ key: 'i1', rule: 'r1', severity: 'MAJOR', type: 'BUG', message: 'msg', file: 'src/target.ts' }],
};

test('verifyBatch succeeds when all checks pass', async () => {
  const fakeGit = {
    async changedFiles() {
      return ['src/target.ts'];
    },
    async diffStats() {
      return { files: 1, added: 10, removed: 2 };
    },
    async onlyWhitespaceChanged() {
      return false;
    },
  } as unknown as Git;

  const fakeExec: Exec = async () => {
    return { code: 0, stdout: 'tests passed', stderr: '' };
  };

  const verdict = await verifyBatch({
    batch,
    git: fakeGit,
    worktreeDir: '/work',
    exec: fakeExec,
    testCommand: 'npm test',
    maxChangedLines: 50,
  });

  assert.strictEqual(verdict.ok, true);
  assert.deepStrictEqual(verdict.reasons, []);
});

test('verifyBatch rejects when no files changed', async () => {
  const fakeGit = {
    async changedFiles() {
      return [];
    },
    async diffStats() {
      return { files: 0, added: 0, removed: 0 };
    },
  } as unknown as Git;

  const fakeExec: Exec = async () => ({ code: 0, stdout: '', stderr: '' });

  const verdict = await verifyBatch({
    batch,
    git: fakeGit,
    worktreeDir: '/work',
    exec: fakeExec,
    testCommand: 'npm test',
  });

  assert.strictEqual(verdict.ok, false);
  assert.strictEqual(verdict.reasons.some((r) => r.includes('No files changed')), true);
});

test('verifyBatch rejects when changed file does not match batch file', async () => {
  const fakeGit = {
    async changedFiles() {
      return ['src/target.ts', 'src/unauthorized.ts'];
    },
    async diffStats() {
      return { files: 2, added: 15, removed: 2 };
    },
  } as unknown as Git;

  const fakeExec: Exec = async () => ({ code: 0, stdout: '', stderr: '' });

  const verdict = await verifyBatch({
    batch,
    git: fakeGit,
    worktreeDir: '/work',
    exec: fakeExec,
    testCommand: 'npm test',
  });

  assert.strictEqual(verdict.ok, false);
  assert.strictEqual(verdict.reasons.some((r) => r.includes('is not batch file')), true);
});

test('verifyBatch rejects when maxChangedLines exceeded', async () => {
  const fakeGit = {
    async changedFiles() {
      return ['src/target.ts'];
    },
    async diffStats() {
      return { files: 1, added: 100, removed: 20 };
    },
  } as unknown as Git;

  const fakeExec: Exec = async () => ({ code: 0, stdout: '', stderr: '' });

  const verdict = await verifyBatch({
    batch,
    git: fakeGit,
    worktreeDir: '/work',
    exec: fakeExec,
    testCommand: 'npm test',
    maxChangedLines: 50,
  });

  assert.strictEqual(verdict.ok, false);
  assert.strictEqual(verdict.reasons.some((r) => r.includes('exceeds maxChangedLines')), true);
});

test('verifyBatch rejects when test command fails', async () => {
  const fakeGit = {
    async changedFiles() {
      return ['src/target.ts'];
    },
    async diffStats() {
      return { files: 1, added: 5, removed: 1 };
    },
  } as unknown as Git;

  const fakeExec: Exec = async () => ({ code: 1, stdout: '', stderr: 'AssertionError' });

  const verdict = await verifyBatch({
    batch,
    git: fakeGit,
    worktreeDir: '/work',
    exec: fakeExec,
    testCommand: 'npm test',
  });

  assert.strictEqual(verdict.ok, false);
  assert.strictEqual(verdict.reasons.some((r) => r.includes('Test command failed with exit code 1')), true);
});

test('verifyBatch rejects a whitespace-only change before running tests', async () => {
  let ranTests = false;
  const fakeGit = {
    async changedFiles() { return ['src/target.ts']; },
    async diffStats() { return { files: 1, added: 2, removed: 2 }; },
    async onlyWhitespaceChanged() { return true; },
  } as unknown as Git;
  const fakeExec: Exec = async () => { ranTests = true; return { code: 0, stdout: '', stderr: '' }; };
  const verdict = await verifyBatch({ batch, git: fakeGit, worktreeDir: '/work', exec: fakeExec, testCommand: 'npm test' });
  assert.strictEqual(verdict.ok, false);
  assert.ok(verdict.reasons[0].includes('Only whitespace'));
  assert.strictEqual(ranTests, false);
});

function gitWith(changed: string[], lines: number[] = [17]) {
  return {
    async changedFiles() { return changed; },
    async diffStats() { return { files: changed.length, added: 3, removed: 1 }; },
    async onlyWhitespaceChanged() { return false; },
    async changedLines() { return lines; },
  } as unknown as Git;
}
const passExec: Exec = async () => ({ code: 0, stdout: 'ok', stderr: '' });

test('verifyBatch rejects a fix when no test runs its changed lines', async () => {
  const verdict = await verifyBatch({
    batch, git: gitWith(['src/target.ts']), worktreeDir: '/work', exec: passExec, testCommand: 'npx jest',
    coverage: 'jest', measureCoverage: async () => ({ uncovered: [17] }),
  });
  assert.strictEqual(verdict.ok, false);
  assert.ok(verdict.reasons[0].includes('No test runs changed line(s) 17 of src/target.ts'));
});

test('verifyBatch accepts a covered fix that also adds a test file', async () => {
  const verdict = await verifyBatch({
    batch, git: gitWith(['src/target.ts', 'src/__tests__/target.spec.ts']), worktreeDir: '/work', exec: passExec,
    testCommand: 'npx jest', coverage: 'jest', measureCoverage: async () => ({ uncovered: [] }),
  });
  assert.deepStrictEqual(verdict.reasons, []);
});

test('verifyBatch does not ask for coverage of a flagged test file', async () => {
  const testBatch = { ...batch, file: 'test/functional/custom-transform.spec.ts' };
  const verdict = await verifyBatch({
    batch: testBatch, git: gitWith(['test/functional/custom-transform.spec.ts']), worktreeDir: '/work', exec: passExec,
    testCommand: 'npx jest', coverage: 'jest', measureCoverage: async () => { throw new Error('not called'); },
  });
  assert.deepStrictEqual(verdict.reasons, []);
});

test('verifyBatch rejects when coverage cannot be measured', async () => {
  const errored = await verifyBatch({
    batch, git: gitWith(['src/target.ts']), worktreeDir: '/work', exec: passExec, testCommand: 'npx jest',
    coverage: 'jest', measureCoverage: async () => ({ error: 'no report' }),
  });
  assert.ok(errored.reasons[0].includes('Could not measure test coverage of the change: no report'));
  const thrown = await verifyBatch({
    batch, git: gitWith(['src/target.ts']), worktreeDir: '/work', exec: passExec, testCommand: 'npx jest',
    coverage: 'jest', measureCoverage: async () => { throw new Error('boom'); },
  });
  assert.ok(thrown.reasons[0].includes('boom'));
  const noLines = await verifyBatch({
    batch, git: gitWith(['src/target.ts'], []), worktreeDir: '/work', exec: passExec, testCommand: 'npx jest',
    coverage: 'jest', measureCoverage: async () => { throw new Error('not called'); },
  });
  assert.strictEqual(noLines.ok, true);
});

test('verifyBatch rejects a change that passes the tests but does not compile', async () => {
  const fakeGit = {
    async changedFiles() { return ['src/target.ts']; },
    async diffStats() { return { files: 1, added: 3, removed: 2 }; },
    async onlyWhitespaceChanged() { return false; },
  } as unknown as Git;
  const ran: string[] = [];
  const fakeExec: Exec = async (cmd, args) => {
    ran.push([cmd, ...args].join(' '));
    if (cmd === 'npx' && args[0] === 'tsc') return { code: 2, stdout: "src/Elder.ts(371,3): error TS1005: ',' expected.", stderr: '' };
    return { code: 0, stdout: 'tests passed', stderr: '' };
  };
  const verdict = await verifyBatch({ batch, git: fakeGit, worktreeDir: '/w', exec: fakeExec, testCommand: 'npx jest', typecheckCommand: 'npx tsc --noEmit -p .' });
  assert.strictEqual(verdict.ok, false);
  assert.match(verdict.reasons[0], /^Type check failed with exit code 2: .*TS1005/);
  assert.deepStrictEqual(ran, ['npx jest', 'npx tsc --noEmit -p .']);
  const { isRepairable } = await import('../src/crew/batches.js');
  assert.strictEqual(isRepairable(verdict.reasons), true);
});
