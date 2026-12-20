import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { uncoveredChangedLines, findFileCoverage, jestUncoveredLines } from '../src/crew/coverage.js';
import { parseAddedLines } from '../src/git.js';
import { isTestFile } from '../src/crew/verifier.js';

const cov = {
  statementMap: {
    '0': { start: { line: 2 }, end: { line: 2 } },
    '1': { start: { line: 5 }, end: { line: 7 } },
    '2': { start: { line: 10 }, end: { line: 10 } },
  },
  s: { '0': 3, '1': 0, '2': 1 },
};

test('uncoveredChangedLines lists changed code lines no test ran', () => {
  assert.deepStrictEqual(uncoveredChangedLines(cov, [1, 2, 6, 10, 20]), [6]);
  assert.deepStrictEqual(uncoveredChangedLines(undefined, [4]), [4]);
});

test('findFileCoverage matches absolute and suffix keys', () => {
  const abs = path.resolve('/w', 'src/a.ts');
  assert.strictEqual(findFileCoverage({ [abs]: cov }, '/w', 'src/a.ts'), cov);
  assert.strictEqual(findFileCoverage({ ['/other/root/src/a.ts']: cov }, '/w', 'src/a.ts'), cov);
  assert.strictEqual(findFileCoverage({}, '/w', 'src/a.ts'), undefined);
});

test('parseAddedLines reads new-side line numbers from -U0 hunks', () => {
  const diff = '@@ -17 +17 @@ x\n-a\n+b\n@@ -30,2 +31,3 @@\n@@ -50,1 +52,0 @@\n';
  assert.deepStrictEqual(parseAddedLines(diff), [17, 31, 32, 33]);
});

test('isTestFile spots test files', () => {
  assert.ok(isTestFile('src/__tests__/a.spec.ts'));
  assert.ok(isTestFile('src/utils/a.test.js'));
  assert.ok(isTestFile('test/a.ts'));
  assert.ok(!isTestFile('src/utils/a.ts'));
});

test('jestUncoveredLines reads the report Jest writes, or says why there is none', async () => {
  const exec = async (_cmd: string, args: string[]) => {
    const dir = args.find((a) => a.startsWith('--coverageDirectory='))!.split('=')[1];
    fs.writeFileSync(path.join(dir, 'coverage-final.json'), JSON.stringify({ [path.resolve('/w', 'src/a.ts')]: cov }));
    return { code: 0, stdout: '', stderr: '' };
  };
  assert.deepStrictEqual(await jestUncoveredLines({ exec, worktreeDir: '/w', file: 'src/a.ts', changedLines: [6, 10] }), {
    uncovered: [6],
  });
  const none = await jestUncoveredLines({
    exec: async () => ({ code: 1, stdout: '', stderr: 'jest not found' }),
    worktreeDir: '/w', file: 'src/a.ts', changedLines: [6],
  });
  assert.ok('error' in none && none.error.includes('jest not found'));
});
