import test from 'node:test';
import assert from 'node:assert';
import { Git, GitError } from '../src/git.js';
import { Exec } from '../src/git.js';

test('Git module with fake exec', async () => {
  const calls: { cmd: string; args: string[]; cwd: string }[] = [];
  const fakeExec: Exec = async (cmd, args, opts) => {
    calls.push({ cmd, args, cwd: opts.cwd });
    if (args.includes('rev-parse')) {
      return { code: 0, stdout: 'abc1234\n', stderr: '' };
    }
    if (args.includes('--name-only')) {
      return { code: 0, stdout: 'src/config.ts\n', stderr: '' };
    }
    if (args.includes('ls-files')) {
      return { code: 0, stdout: 'src/new.ts\n', stderr: '' };
    }
    if (args.includes('--numstat')) {
      return { code: 0, stdout: '10\t5\tsrc/config.ts\n', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  const git = new Git(fakeExec, '/repo');
  const head = await git.currentHead();
  assert.strictEqual(head, 'abc1234');

  await git.createWorktree('feat', '/work', 'HEAD');
  assert.strictEqual(calls.some((c) => c.args.includes('worktree')), true);

  const files = await git.changedFiles('/work');
  assert.deepStrictEqual(files.sort(), ['src/config.ts', 'src/new.ts']);

  const stats = await git.diffStats('/work');
  assert.deepStrictEqual(stats, { files: 1, added: 10, removed: 5 });

  assert.strictEqual(await git.onlyWhitespaceChanged('/work'), false);
  await git.resetSoft('/work', 'origin/main');
  assert.ok(calls.some((c) => c.args.join(' ') === 'reset --soft origin/main' && c.cwd === '/work'));

  await git.commitAll('/work', 'fix: test');
  await git.push('/work', 'feat');
});

test('GitError on failure', async () => {
  const fakeExec: Exec = async () => {
    return { code: 1, stdout: '', stderr: 'fatal: error' };
  };
  const git = new Git(fakeExec, '/repo');
  await assert.rejects(async () => {
    await git.currentHead();
  }, GitError);
});
