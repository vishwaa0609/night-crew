import test from 'node:test';
import assert from 'node:assert';
import { watchQualityGates } from '../src/crew/gate-watch.js';

function makeCtx(gates: Record<number, any>, entries: any[]) {
  const comments: [number, string][] = [];
  const closed: number[] = [];
  const updates: any[] = [];
  const events: string[] = [];
  const asked: any[] = [];
  const ctx = {
    ledger: { list: () => entries, upsert: (e: any) => updates.push(e) },
    sonar: {
      qualityGate: async (q: any) => {
        asked.push(q);
        const g = gates[Number(q.pullRequest)];
        if (g instanceof Error) throw g;
        return g;
      },
    } as any,
    runlog: { append: (_a: string, e: string, d: string) => events.push(`${e} ${d}`) } as any,
    projectKey: 'owner_target',
    commentOnPr: async (n: number, c: string) => { comments.push([n, c]); },
    closePr: async (n: number) => { closed.push(n); },
  };
  return { ctx, comments, closed, updates, events, asked };
}

test('a passing gate is noted on the PR and recorded once', async () => {
  const t = makeCtx({ 1: { status: 'OK', conditions: [] } }, [
    { key: 'a', prNumber: 1, status: 'pr_opened' },
    { key: 'b', prNumber: 2, status: 'pr_opened', gate: 'OK' },
  ]);
  await watchQualityGates(t.ctx as any);
  assert.deepStrictEqual(t.asked, [{ projectKey: 'owner_target', pullRequest: '1' }]);
  assert.strictEqual(t.comments.length, 1);
  assert.deepStrictEqual(t.closed, []);
  assert.deepStrictEqual(t.updates, [{ key: 'a', gate: 'OK' }]);
});

test('a failing gate closes the PR with the reason and requeues the batch', async () => {
  const t = makeCtx(
    {
      3: {
        status: 'ERROR',
        conditions: [
          { status: 'ERROR', metricKey: 'new_reliability_rating', actualValue: '3', comparator: 'GT', errorThreshold: '1' },
          { status: 'OK', metricKey: 'new_coverage' },
        ],
      },
    },
    [{ key: 'c', prNumber: 3, status: 'pr_opened' }]
  );
  await watchQualityGates(t.ctx as any);
  assert.deepStrictEqual(t.closed, [3]);
  assert.ok(t.comments[0][1].includes('new_reliability_rating = 3'));
  assert.strictEqual(t.updates[0].status, 'failed');
  assert.strictEqual(t.updates[0].gate, 'ERROR');
});

test('a pending gate or an API error changes nothing', async () => {
  const t = makeCtx({ 4: { status: 'NONE', conditions: [] }, 5: new Error('500 Internal Server Error') }, [
    { key: 'd', prNumber: 4, status: 'pr_opened' },
    { key: 'e', prNumber: 5, status: 'pr_opened' },
  ]);
  await watchQualityGates(t.ctx as any);
  assert.deepStrictEqual(t.closed, []);
  assert.deepStrictEqual(t.updates, []);
  assert.ok(t.events.some((e) => e.startsWith('gate_pending')));
  assert.ok(t.events.some((e) => e.startsWith('gate_error')));
});

test('a 404 right after the PR opens counts as pending, not an error', async () => {
  const t = makeCtx({ 6: new Error('Sonar API 404 Not Found') }, [
    { key: 'f', prNumber: 6, status: 'pr_opened' },
  ]);
  await watchQualityGates(t.ctx as any);
  assert.deepStrictEqual(t.updates, []);
  assert.ok(t.events.some((e) => e.startsWith('gate_pending')));
  assert.ok(!t.events.some((e) => e.startsWith('gate_error')));
});

test('a PR SonarQube could not analyse says why', async () => {
  const t = makeCtx({ 1: { status: 'NONE', conditions: [] } }, [{ key: 'a', prNumber: 1, status: 'pr_opened' }]);
  (t.ctx.sonar as any).failedAnalysis = async () => 'Automatic Analysis failed';
  await watchQualityGates(t.ctx as any);
  assert.deepStrictEqual(t.events, ['gate_pending PR 1: NONE (SonarQube analysis failed: Automatic Analysis failed)']);
});

test('SonarClient.failedAnalysis reports only a failed latest analysis of that PR', async () => {
  const { SonarClient } = await import('../src/sonar/client.js');
  const client: any = new (SonarClient as any)({ token: 't', host: 'https://example.invalid', organization: 'o' });
  client.request = async () => ({ tasks: [
    { pullRequest: '2', status: 'SUCCESS' },
    { pullRequest: '1', status: 'FAILED', errorMessage: 'boom' },
    { pullRequest: '1', status: 'SUCCESS' },
  ] });
  assert.strictEqual(await client.failedAnalysis('p', 1), 'boom');
  assert.strictEqual(await client.failedAnalysis('p', 2), undefined);
  assert.strictEqual(await client.failedAnalysis('p', 3), undefined);
});
