import { LedgerEntry } from '../state/ledger.js';
import { SonarClient } from '../sonar/client.js';
import { RunLog } from '../state/runlog.js';

export async function watchQualityGates(ctx: {
  ledger: { list: () => LedgerEntry[]; upsert: (entry: LedgerEntry) => void };
  sonar: SonarClient;
  runlog: RunLog;
  commentOnPr: (prNumber: number, comment: string) => Promise<void>;
}): Promise<void> {
  const entries = ctx.ledger.list();
  const prEntries = entries.filter((e) => e.status === 'pr_opened' && !e.prUrl?.includes('/gate/'));

  for (const entry of prEntries) {
    if (!entry.prNumber) continue;

    try {
      const gate = await ctx.sonar.qualityGate({
        projectKey: 'night-crew',
        pullRequest: String(entry.prNumber),
      });

      if (gate.status === 'OK' || gate.status === 'ERROR') {
        const isPassed = gate.status === 'OK';
        const comment = isPassed
          ? 'SonarQube Cloud quality gate: passed'
          : `SonarQube Cloud quality gate failed: ${gate.conditions.map((c: any) => c.status).join(', ')}`;

        await ctx.commentOnPr(entry.prNumber, comment);

        const event = isPassed ? 'gate_passed' : 'gate_failed';
        ctx.runlog.append('verifier', event, `PR ${entry.prNumber}`);

        const updatedEntry = {
          ...entry,
          gate: gate.status,
        };
        ctx.ledger.upsert(updatedEntry);
      }
    } catch (err) {
      console.error(`Failed to watch quality gate for PR ${entry.prNumber}:`, err);
    }
  }
}
