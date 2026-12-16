import test from 'node:test';
import assert from 'node:assert';
import { summarizeNight } from '../src/crew/report.js';

test('summarizeNight computes correct summary', () => {
  const ledger = [{ key: '1', status: 'pr_opened', prNumber: 1 } as any];
  const runlog = [{ ts: new Date().toISOString(), agent: 'x', event: 'cost', detail: '0.5' } as any];
  
  const summary = summarizeNight(ledger, runlog, 10, 5);
  
  assert.strictEqual(summary.prList[0], 1);
  assert.strictEqual(summary.totalCostUsd, 0.5);
  assert.strictEqual(summary.counts['pr_opened'], 1);
});
