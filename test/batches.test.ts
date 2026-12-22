import test from 'node:test';
import assert from 'node:assert';
import { planBatches, describeBatch } from '../src/crew/batches.js';
import { SonarIssue } from '../src/sonar/client.js';

test('planBatches groups by file and rule, splits by maxBatchSize, sorts by severity', () => {
  const issues: SonarIssue[] = [
    { key: 'i1', rule: 'ruleA', severity: 'MAJOR', type: 'BUG', message: 'msg1', file: 'src/a.ts', line: 10 },
    { key: 'i2', rule: 'ruleA', severity: 'CRITICAL', type: 'BUG', message: 'msg2', file: 'src/a.ts', line: 12 },
    { key: 'i3', rule: 'ruleB', severity: 'BLOCKER', type: 'VULN', message: 'msg3', file: 'src/b.ts', line: 5 },
    { key: 'i4', rule: 'ruleA', severity: 'MINOR', type: 'CODE_SMELL', message: 'msg4', file: 'src/a.ts', line: 20 },
  ];

  const batches = planBatches(issues, { maxBatchSize: 2, maxBatches: 10 });
  // There are 3 issues for ruleA in src/a.ts, split into chunks of 2 -> 2 batches, plus 1 batch for ruleB in src/b.ts = 3 batches total
  assert.strictEqual(batches.length, 3);
  assert.strictEqual(batches[0].file, 'src/b.ts');
  assert.strictEqual(batches[0].rule, 'ruleB');
  assert.strictEqual(batches[0].issues.length, 1);
});

test('planBatches respects skip function and maxBatches', () => {
  const issues: SonarIssue[] = [
    { key: 'i1', rule: 'ruleA', severity: 'MAJOR', type: 'BUG', message: 'msg1', file: 'src/a.ts' },
    { key: 'i2', rule: 'ruleB', severity: 'MAJOR', type: 'BUG', message: 'msg2', file: 'src/b.ts' },
  ];

  const batches = planBatches(issues, {
    skip: (key) => key.includes('ruleA'),
    maxBatches: 5,
  });

  assert.strictEqual(batches.length, 1);
  assert.strictEqual(batches[0].rule, 'ruleB');
});

test('describeBatch produces correct description text', () => {
  const batch = {
    key: 'ruleA:src/a.ts:1234567890ab',
    rule: 'ruleA',
    file: 'src/a.ts',
    issues: [
      { key: 'i1', rule: 'ruleA', severity: 'MAJOR', type: 'BUG', message: 'Fix typo', file: 'src/a.ts', line: 15 },
    ],
  };

  const desc = describeBatch(batch);
  assert.match(desc, /Fix exactly these SonarQube issues/);
  assert.match(desc, /- \[ruleA\] line 15: Fix typo/);
});

test('planBatches leaves out workflow files the token cannot push', () => {
  const issues: SonarIssue[] = [
    { key: 'w1', rule: 'githubactions:S6505', severity: 'MAJOR', type: 'VULN', message: 'm', file: '.github/workflows/node.js.yml', line: 3 },
    { key: 's1', rule: 'ruleA', severity: 'MINOR', type: 'BUG', message: 'm', file: 'src/a.ts', line: 1 },
  ];
  const batches = planBatches(issues);
  assert.deepStrictEqual(batches.map((b) => b.file), ['src/a.ts']);
});

test('describeBatch passes the last rejection reason to Tirion', () => {
  const batch = { key: 'k', rule: 'r:1', file: 'a.ts', issues: [{ key: 'i', rule: 'r:1', file: 'a.ts', line: 3, message: 'm' } as any], previousRejection: 'only whitespace changed' };
  assert.match(describeBatch(batch), /earlier attempt at this batch was rejected[^\n]*only whitespace changed/);
  assert.doesNotMatch(describeBatch({ ...batch, previousRejection: undefined }), /earlier attempt/);
});

test('isRepairable accepts only test and coverage failures', async () => {
  const { isRepairable } = await import('../src/crew/batches.js');
  assert.strictEqual(isRepairable(['No test runs changed line(s) 17 of a.ts; add a test that covers them']), true);
  assert.strictEqual(isRepairable(['Test command failed with exit code 1: boom']), true);
  assert.strictEqual(isRepairable(['No files changed']), false);
  assert.strictEqual(isRepairable(['Test command failed with exit code 1: x', 'Changed file b.ts is not batch file a.ts']), false);
  assert.strictEqual(isRepairable([]), false);
});

test('describeBatch shows the flagged lines with context when the source is given', async () => {
  const { codeExcerpt } = await import('../src/crew/batches.js');
  const src = Array.from({ length: 40 }, (_, i) => `line${i + 1}`).join('\n');
  const ex = codeExcerpt(src, [5, 30], 2);
  assert.ok(ex.includes('   5| line5') && ex.includes('   3| line3') && ex.includes('  32| line32'));
  assert.ok(ex.includes('...'));
  assert.ok(!ex.includes('line10'));
  const batch = { key: 'k', rule: 'r', file: 'a.ts', issues: [{ key: 'i', rule: 'r', file: 'a.ts', line: 5, message: 'm' } as any] };
  assert.match(describeBatch(batch, src), /flagged code in a\.ts[\s\S]*   5\| line5/);
  assert.doesNotMatch(describeBatch(batch), /flagged code/);
});

test('planBatches puts untried work before work that was tried and rejected', () => {
  const mk = (key: string, file: string, rule: string, severity: string): SonarIssue =>
    ({ key, file, rule, severity, message: 'm', line: 1 }) as unknown as SonarIssue;
  const issues = [
    mk('a', 'src/duration.js', 'javascript:S8786', 'MAJOR'),
    mk('b', 'src/zones/IANAZone.js', 'javascript:S8786', 'MAJOR'),
    mk('c', 'src/datetime.js', 'javascript:S7773', 'MINOR'),
  ];
  const tried = new Set([planBatches([issues[0]])[0].key]);
  const plan = planBatches(issues, {
    tries: (b) => (tried.has(b.key) ? 1 : 0) + (b.rule === 'javascript:S8786' ? 1 : 0),
  });
  assert.deepStrictEqual(plan.map((b) => b.file), ['src/datetime.js', 'src/zones/IANAZone.js', 'src/duration.js']);
});
