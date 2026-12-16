import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ledger, batchKey } from '../src/state/ledger.ts';

test('batchKey generates deterministic keys with 12 hex chars', () => {
  const k1 = batchKey('sonar:bug', 'src/foo.ts', ['ISSUE-2', 'ISSUE-1']);
  const k2 = batchKey('sonar:bug', 'src/foo.ts', ['ISSUE-1', 'ISSUE-2']);
  assert.equal(k1, k2);
  const lastColon = k1.lastIndexOf(':');
  const hexPart = k1.slice(lastColon + 1);
  assert.equal(hexPart.length, 12);
});

test('Ledger load, upsert, list, stats, save atomic', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-crew-ledger-'));
  const ledgerPath = path.join(tmpDir, 'state', 'ledger.json');

  let fixedTime = new Date('2025-01-01T00:00:00Z');
  const nowFn = () => fixedTime;

  const ledger = new Ledger(ledgerPath, nowFn);

  // Load missing file
  ledger.load();
  assert.equal(ledger.list().length, 0);
  assert.deepEqual(ledger.stats(), {
    queued: 0,
    fixing: 0,
    verifying: 0,
    pr_opened: 0,
    rejected: 0,
    failed: 0,
  });

  const bKey = batchKey('rule1', 'src/a.ts', ['ISSUE-1']);
  assert.equal(ledger.has(bKey), false);
  assert.equal(ledger.get(bKey), undefined);

  // Upsert to queued
  const entry1 = ledger.upsert({
    key: bKey,
    rule: 'rule1',
    file: 'src/a.ts',
    issueKeys: ['ISSUE-1'],
    status: 'queued',
  });

  assert.equal(entry1.attempts, 0);
  assert.equal(entry1.status, 'queued');
  assert.equal(ledger.has(bKey), true);

  // Upsert to fixing (should increment attempts to 1)
  const entry2 = ledger.upsert({
    key: bKey,
    status: 'fixing',
  });
  assert.equal(entry2.attempts, 1);
  assert.equal(entry2.status, 'fixing');

  // Upsert to fixing again (should not increment attempts if status was already fixing)
  const entry3 = ledger.upsert({
    key: bKey,
    status: 'fixing',
  });
  assert.equal(entry3.attempts, 1);

  // Upsert to pr_opened with prNumber and prUrl
  const entry4 = ledger.upsert({
    key: bKey,
    status: 'pr_opened',
    prNumber: 123,
    prUrl: 'https://github.com/pr/123',
  });
  assert.equal(entry4.status, 'pr_opened');
  assert.equal(entry4.prNumber, 123);
  assert.equal(entry4.prUrl, 'https://github.com/pr/123');

  // Stats check
  const stats = ledger.stats();
  assert.equal(stats.pr_opened, 1);
  assert.equal(stats.queued, 0);

  // Load in a new Ledger instance from same file
  const ledger2 = new Ledger(ledgerPath, nowFn);
  ledger2.load();
  assert.equal(ledger2.list().length, 1);
  assert.equal(ledger2.get(bKey)?.prNumber, 123);
});
