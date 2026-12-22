import { LedgerEntry } from '../state/ledger.js';
import { SonarClient } from '../sonar/client.js';
import { RunLog } from '../state/runlog.js';

function describeConditions(conditions: any[]): string {
  const failed = conditions.filter((c: any) => c.status === 'ERROR');
  if (failed.length === 0) return 'no failing condition reported';
  return failed
    .map((c: any) => `${c.metricKey ?? 'condition'} = ${c.actualValue ?? '?'} (needs ${c.comparator === 'GT' ? '<=' : '>='} ${c.errorThreshold ?? '?'})`)
    .join('; ');
}

/**
 * SonarQube Cloud is the final judge of each crew PR. A passing gate is noted on the PR. A failing
 * gate closes the PR with the reason and puts the batch back in the queue (failed), so a later shift
 * tries again within its attempt limit.
 */
export async function watchQualityGates(ctx: {
  ledger: { list: () => LedgerEntry[]; upsert: (entry: Partial<LedgerEntry> & { key: string }) => unknown };
  sonar: SonarClient;
  runlog: RunLog;
  projectKey: string;
  commentOnPr: (prNumber: number, comment: string) => Promise<void>;
  closePr: (prNumber: number) => Promise<void>;
}): Promise<void> {
  const prEntries = ctx.ledger.list().filter((e) => e.status === 'pr_opened' && e.prNumber && !e.gate);

  for (const entry of prEntries) {
    const prNumber = entry.prNumber as number;
    try {
      const gate = await ctx.sonar.qualityGate({ projectKey: ctx.projectKey, pullRequest: String(prNumber) });

      if (gate.status === 'OK') {
        await ctx.commentOnPr(prNumber, 'SonarQube Cloud quality gate: passed. Night Crew keeps this PR open for review.');
        ctx.runlog.append('verifier', 'gate_passed', `PR ${prNumber}`);
        ctx.ledger.upsert({ key: entry.key, gate: 'OK' });
      } else if (gate.status === 'ERROR') {
        const why = describeConditions(gate.conditions);
        await ctx.commentOnPr(
          prNumber,
          `SonarQube Cloud quality gate failed: ${why}.\n\nNight Crew is closing this PR; the issue goes back in the queue for another attempt.`
        );
        await ctx.closePr(prNumber);
        ctx.runlog.append('verifier', 'gate_failed', `PR ${prNumber}: ${why}; PR closed, batch requeued`);
        ctx.ledger.upsert({ key: entry.key, gate: 'ERROR', status: 'failed', reason: `Quality gate failed on PR ${prNumber}: ${why}` });
      } else {
        // NONE means SonarQube has no analysis of the PR; say why when its last attempt failed.
        const why = gate.status === 'NONE' && ctx.sonar.failedAnalysis ? await ctx.sonar.failedAnalysis(ctx.projectKey, prNumber).catch(() => undefined) : undefined;
        ctx.runlog.append('verifier', 'gate_pending', `PR ${prNumber}: ${gate.status}${why ? ` (SonarQube analysis failed: ${why})` : ''}`);
      }
    } catch (err: any) {
      const message = String(err?.message ?? err);
      // Sonar answers 404 until it has analysed a new PR; that is "not yet", not a failure.
      const event = /\b404\b/.test(message) ? 'gate_pending' : 'gate_error';
      ctx.runlog.append('verifier', event, `PR ${prNumber}: ${message}`);
    }
  }
}
