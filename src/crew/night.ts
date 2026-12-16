import path from 'node:path';
import fs from 'node:fs';
import { NightCrewContext } from '../context.js';
import { Batch, planBatches, describeBatch } from './batches.js';
import { verifyBatch } from './verifier.js';
import { parseModelList, tirionModelName, isQuotaError, createCrewRouter } from './models.js';
import { createCrewAgents } from './agents.js';
import { createBatchWorkflow, runBatch, BatchWorkflowDeps } from './batch-workflow.js';
import { sweepStale, TirionFixer, tirionProfile } from './tirion.js';
import { createOmega } from '@future-agi/omega-core';

export interface RunNightShiftOptions {
  until?: Date;
  maxBatches?: number;
  dryRun?: boolean;
}

export interface NightShiftStats {
  issuesFound: number;
  batchesPlanned: number;
  batchesAttempted: number;
  succeeded: number;
  rejected: number;
  failed: number;
  prsOpened: number;
}

export function createBatchDeps(ctx: NightCrewContext, currentModelRef: { model: string }): BatchWorkflowDeps {
  const { config, git, github, runlog, fixer } = ctx;
  const stateDir = config.STATE_DIR;
  const worktreesDir = path.join(stateDir, 'worktrees');

  return {
    prepare: async (batch: Batch) => {
      // safe batch key hash or sanitised name
      const safeKey = batch.key.replace(/[^a-zA-Z0-9_-]/g, '_');
      const worktreeDir = path.join(worktreesDir, safeKey);
      
      // branch name: night-crew/<rule>-<short key hash>
      const parts = batch.key.split(':');
      const rule = parts[0] || 'rule';
      const shortHash = parts[parts.length - 1] || 'hash';
      const branch = `night-crew/${rule}-${shortHash}`;

      fs.mkdirSync(path.dirname(worktreeDir), { recursive: true });

      // Clean existing worktree if any
      try {
        await git.removeWorktree(worktreeDir);
      } catch {
        // ignore if not active
      }

      // remove directory if it still exists
      if (fs.existsSync(worktreeDir)) {
        fs.rmSync(worktreeDir, { recursive: true, force: true });
      }

      await git.createWorktree(branch, worktreeDir, 'main');

      return { worktreeDir, branch };
    },

    fix: async (batch: Batch, worktreeDir: string) => {
      // If quota error occurred previously, fixer uses currentModelRef.model
      let res = await fixer.fix(batch, worktreeDir);
      
      if (res.status === 'failed' || res.status === 'timed_out' || isQuotaError(res.finalText)) {
        if (isQuotaError(res.finalText)) {
          runlog.append('tirion', 'quota_error', `Quota error encountered for batch ${batch.key}, rotating model`);
          // Rotate model
          const modelList = parseModelList(config.NIGHT_CREW_MODEL);
          const currentIndex = modelList.indexOf(currentModelRef.model);
          const nextModel = modelList[(currentIndex + 1) % modelList.length];
          if (nextModel && nextModel !== currentModelRef.model) {
            currentModelRef.model = nextModel;
            runlog.append('tirion', 'model_rotated', `Rotated to model ${nextModel}`);
            
            // Re-create fixer profile with new model
            const profile = tirionProfile({
              bin: config.TIRION_BIN,
              timeoutS: config.TIRION_TIMEOUT_S,
              model: nextModel,
              env: {
                ...process.env,
                GEMINI_API_KEY: config.GEMINI_API_KEY,
              },
            });
            const rotatedFixer = new TirionFixer({
              storePath: path.join(config.STATE_DIR, 'sessions'),
              supervisorId: 'night-crew',
              profile,
            });
            res = await rotatedFixer.fix(batch, worktreeDir);
          }
        }
      }

      return res;
    },

    check: async (batch: Batch, worktreeDir: string) => {
      const verdict = await verifyBatch({
        batch,
        git,
        worktreeDir,
        exec: ctx.exec,
        testCommand: config.TEST_COMMAND,
      });
      return verdict;
    },

    publish: async (batch: Batch, worktreeDir: string, branch: string, prBody: string) => {
      // commit all, push, open PR (reusing existing open PR for same head)
      await git.commitAll(worktreeDir, `fix(${batch.file}): fix ${batch.rule} [night-crew]`);
      await git.push(worktreeDir, branch);

      // Check for existing open PR for this branch head
      const existingPR = await github.findOpenPullRequestByHead(branch);
      let pr;
      if (existingPR) {
        pr = existingPR;
      } else {
        const title = `night-crew: fix ${batch.rule} in ${batch.file}`;
        pr = await github.createPullRequest({
          head: branch,
          base: 'main',
          title,
          body: prBody,
        });
      }

      await github.addLabels(pr.number, ['night-crew', 'automated']);
      return pr;
    },

    log: (agent: string, event: string, detail: any) => {
      runlog.append(agent, event, typeof detail === 'string' ? detail : JSON.stringify(detail));
    },
  };
}

export async function runNightShift(
  ctx: NightCrewContext,
  { until, maxBatches = 20, dryRun = false }: RunNightShiftOptions = {}
): Promise<{ stats: NightShiftStats; batchesAttempted: number }> {
  const { config, sonar, github, git, ledger, runlog, checkpoints, scoutAgent, now } = ctx;

  runlog.append('crew', 'shift_started', 'Night shift started');

  // a. sweep stale Tirion sessions
  try {
    await sweepStale(path.join(config.STATE_DIR, 'sessions'), 'night-crew');
    runlog.append('crew', 'sweep_stale', 'Swept stale Tirion sessions');
  } catch (err: any) {
    runlog.append('crew', 'sweep_stale_error', err.message);
  }

  ledger.load();

  // Model reference for rotation
  const modelList = parseModelList(config.NIGHT_CREW_MODEL);
  const currentModelRef = { model: modelList[0] };
  const deps = createBatchDeps(ctx, currentModelRef);

  const agents = createCrewAgents(currentModelRef.model);
  const router = createCrewRouter(modelList);
  const workflow = createBatchWorkflow(deps, agents.reviewer);

  const app = createOmega({
    providers: [router],
    tools: workflow.tools,
  });

  ctx.workflow = workflow;
  ctx.app = app;

  let batchesAttempted = 0;
  const stats: NightShiftStats = {
    issuesFound: 0,
    batchesPlanned: 0,
    batchesAttempted: 0,
    succeeded: 0,
    rejected: 0,
    failed: 0,
    prsOpened: 0,
  };

  // b. Resume first: for every checkpoint thread whose ledger entry is not terminal (pr_opened, rejected), call runBatch to finish it
  const threads = checkpoints.threads();
  for (const threadId of threads) {
    const entry = ledger.get(threadId);
    if (!entry || (entry.status !== 'pr_opened' && entry.status !== 'rejected')) {
      // Find batch or construct dummy batch from entry
      const batch: Batch = {
        key: threadId,
        rule: entry?.rule || 'unknown',
        file: entry?.file || 'unknown',
        issues: [],
      };
      runlog.append('crew', 'resumed', `Resuming thread ${threadId}`);
      ledger.upsert({ key: threadId, status: 'fixing' });

      try {
        batchesAttempted++;
        const run = await runBatch({
          app,
          workflow,
          batch,
          store: checkpoints,
          log: (ev: any) => {
            runlog.append('crew', 'workflow_event', JSON.stringify(ev));
          },
        });

        const output = run.output || run.result;
        const parsed = typeof output === 'string' ? JSON.parse(output || '{}') : (output || {});
        
        if (parsed.published) {
          ledger.upsert({
            key: threadId,
            status: 'pr_opened',
            prNumber: parsed.number,
            prUrl: parsed.url,
          });
          stats.succeeded++;
          stats.prsOpened++;
        } else if (parsed.reason && parsed.reason.includes('Review rejected')) {
          ledger.upsert({
            key: threadId,
            status: 'rejected',
            reason: parsed.reason,
          });
          stats.rejected++;
        } else {
          ledger.upsert({
            key: threadId,
            status: 'failed',
            reason: parsed.reason || 'Workflow execution failed',
          });
          stats.failed++;
        }
      } catch (err: any) {
        ledger.upsert({
          key: threadId,
          status: 'failed',
          reason: err.message,
        });
        stats.failed++;
      }
    }
  }

  // c. Scout: sonar.listOpenIssues, planBatches skipping ledger keys that are pr_opened or rejected or have attempts >= 2
  let issues: any[] = [];
  try {
    issues = await sonar.listOpenIssues({
      projectKey: config.SONAR_PROJECT_KEY,
      organization: config.SONAR_ORG,
    });
  } catch (err: any) {
    runlog.append('scout', 'sonar_error', err.message);
  }

  stats.issuesFound = issues.length;
  runlog.append('scout', 'issues_listed', `Found ${issues.length} open issues`);

  const plannedBatches = planBatches(issues, {
    maxBatches,
    skip: (key: string) => {
      const entry = ledger.get(key);
      if (!entry) return false;
      if (entry.status === 'pr_opened' || entry.status === 'rejected') return true;
      if (entry.attempts >= 2) return true;
      return false;
    },
  });

  stats.batchesPlanned = plannedBatches.length;

  // Run scout agent on the plan JSON and log its night plan text
  const planSummary = plannedBatches.map((b) => ({
    rule: b.rule,
    file: b.file,
    issueCount: b.issues.length,
    severity: b.issues[0]?.severity || 'MAJOR',
  }));

  try {
    const scoutRun = await scoutAgent.run({
      input: JSON.stringify(planSummary),
    });
    const nightPlanText = scoutRun.content || scoutRun.result || 'No night plan generated';
    runlog.append('scout', 'night_plan', nightPlanText);
  } catch (err: any) {
    runlog.append('scout', 'night_plan_error', err.message);
  }

  if (dryRun) {
    ledger.save();
    runlog.append('crew', 'shift_ended', 'Dry run ended after planning');
    return { stats, batchesAttempted };
  }

  // d. For each batch while now() < until (stop with "out_of_time" when less than 12 minutes remain)
  const untilDate = until || new Date(now().getTime() + 8 * 60 * 60 * 1000); // default 8 hours ahead if not specified

  for (const batch of plannedBatches) {
    const timeLeftMs = untilDate.getTime() - now().getTime();
    const twelveMinutesMs = 12 * 60 * 1000;
    if (timeLeftMs < twelveMinutesMs) {
      runlog.append('crew', 'out_of_time', 'Less than 12 minutes remain, stopping shift');
      break;
    }

    batchesAttempted++;
    ledger.upsert({
      key: batch.key,
      rule: batch.rule,
      file: batch.file,
      issueKeys: batch.issues.map((i) => i.key),
      status: 'fixing',
    });

    try {
      const run = await runBatch({
        app,
        workflow,
        batch,
        store: checkpoints,
        log: (ev: any) => {
          // event logged by deps
        },
      });

      const output = run.output || run.result;
      const parsed = typeof output === 'string' ? JSON.parse(output || '{}') : (output || {});

      if (parsed.published) {
        ledger.upsert({
          key: batch.key,
          status: 'pr_opened',
          prNumber: parsed.number,
          prUrl: parsed.url,
        });
        stats.succeeded++;
        stats.prsOpened++;
      } else if (parsed.reason && parsed.reason.includes('Review rejected')) {
        ledger.upsert({
          key: batch.key,
          status: 'rejected',
          reason: parsed.reason,
        });
        stats.rejected++;
      } else {
        ledger.upsert({
          key: batch.key,
          status: 'failed',
          reason: parsed.reason || 'Workflow execution failed',
        });
        stats.failed++;
      }
    } catch (err: any) {
      ledger.upsert({
        key: batch.key,
        status: 'failed',
        reason: err.message,
      });
      stats.failed++;
    }
  }

  // e. Always save the ledger, log "shift_ended" with stats, and return {stats, batchesAttempted}
  ledger.save();
  runlog.append('crew', 'shift_ended', JSON.stringify(stats));

  return { stats, batchesAttempted };
}
