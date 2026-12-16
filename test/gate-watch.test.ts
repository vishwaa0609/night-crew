import test from 'node:test';
import assert from 'node:assert';
import { watchQualityGates } from '../src/crew/gate-watch.js';

test('watchQualityGates comments on and updates PRs', async () => {
  const ledgerEntries: any[] = [{ key: '1', prNumber: 123, status: 'pr_opened' }];
  const commented: number[] = [];
  const updated: any[] = [];
  
  const ctx = {
    ledger: {
      list: () => ledgerEntries,
      upsert: (e: any) => updated.push(e),
    },
    sonar: {
      qualityGate: async () => ({ status: 'OK', conditions: [] }),
    } as any,
    runlog: {
      append: () => {},
    } as any,
    commentOnPr: async (n: number) => { commented.push(n); },
  };

  await watchQualityGates(ctx as any);

  assert.strictEqual(commented.includes(123), true);
  assert.strictEqual(updated.length, 1);
  assert.strictEqual(updated[0].gate, 'OK');
});
