import path from 'node:path';
import fs from 'node:fs';
import { NightCrewContext } from '../context.js';
import { Batch, planBatches, describeBatch, describeRepair, isRepairable, isWorkflowFile, isExampleFile } from './batches.js';
import { verifyBatch } from './verifier.js';
import { parseModelList, tirionModelName, tirionProviderProfile, quotaDayTimeZone, isQuotaError, isProviderBusyError, createCrewRouter } from './models.js';
import { createCrewAgents, runCrewAgent } from './agents.js';
import { createBatchWorkflow, runBatch, BatchWorkflowDeps } from './batch-workflow.js';
import { TirionFixer, tirionProfile, tirionEnv } from './tirion.js';
import { createOmega } from '@future-agi/omega-core';

/** Attempts per batch across shifts before the crew leaves it alone. */
export const MAX_BATCH_ATTEMPTS = 3;

/**
 * Sort weight for a batch from its tries without a PR: its own attempts count most, so every untried
 * batch goes before any tried one; among those, batches of a rule that was tried and rejected go last.
 */
export function triesWithoutPr(entries: any[], batch: { key: string; rule: string }): number {
  let own = 0;
  let rule = 0;
  for (const e of entries) {
    if (e.status === 'pr_opened') continue;
    if (e.key === batch.key) own += e.attempts ?? 0;
    else if (e.rule === batch.rule || String(e.key).startsWith(`${batch.rule}:`)) rule += e.attempts ?? 0;
  }
  return own * 1000 + rule;
}
/** After MAX_BATCH_ATTEMPTS, a batch rests this long, then gets more tries (with the last rejection as feedback). */
export const RETRY_COOLDOWN_H = 12;
export const MAX_TOTAL_ATTEMPTS = 6;
/** Waits-and-retries of Tirion after a per-minute limit or a 503, per Tirion run. */
export const RATE_LIMIT_RETRIES = 2;
export const BACKUP_GAP_MIN = 60;

/** On a backup slot, skip (and log it) when the main slot already ran a shift. */
export function skipBackupSlot(runlog: { read(): any[]; append(a: string, e: string, d: string): void }, now: Date): boolean {
  if (!shiftStartedRecently(runlog.read(), now, BACKUP_GAP_MIN)) return false;
  runlog.append('crew', 'backup_skipped', `Backup slot: a shift started in the last ${BACKUP_GAP_MIN} minutes, nothing to do`);
  return true;
}

/** The issue count for the run log, naming the ones the crew can't fix (workflow files need a scope its token lacks). */
export function describeIssues(issues: { file?: string; rule?: string }[]): string {
  const workflow = issues.filter((i) => i.file && isWorkflowFile(i.file));
  const examples = issues.filter((i) => i.file && isExampleFile(i.file));
  const notes: string[] = [];
  if (workflow.length > 0) {
    notes.push(`${workflow.length} in workflow files, skipped: ${[...new Set(workflow.map((i) => i.rule))].join(', ')}`);
  }
  if (examples.length > 0) notes.push(`${examples.length} in sample, example, docs, benchmark or docker files no test runs, skipped`);
  return notes.length ? `Found ${issues.length} open issues (${notes.join('; ')})` : `Found ${issues.length} open issues`;
}

export function idleShift(): { stats: NightShiftStats; batchesAttempted: number } {
  return { stats: { issuesFound: 0, batchesPlanned: 0, batchesAttempted: 0, succeeded: 0, rejected: 0, failed: 0, prsOpened: 0 }, batchesAttempted: 0 };
}

export function shiftStartedRecently(log: { ts: string; event: string }[], now: Date, minutes: number): boolean {
  const since = now.getTime() - minutes * 60 * 1000;
  return log.some((e) => e.event === 'shift_started' && Date.parse(e.ts) >= since && Date.parse(e.ts) <= now.getTime());
}

export function shouldSkipBatch(
  entry: { status: string; attempts: number; updatedAt?: string } | undefined,
  { retryAll = false, wronglyClaimed = false, now = new Date() }: { retryAll?: boolean; wronglyClaimed?: boolean; now?: Date } = {}
): boolean {
  if (!entry) return false;
  if (entry.status === 'pr_opened') return !(retryAll && wronglyClaimed);
  if (retryAll) return false;
  if (entry.attempts < MAX_BATCH_ATTEMPTS) return false;
  if (entry.attempts >= MAX_TOTAL_ATTEMPTS) return true;
  const last = Date.parse(entry.updatedAt ?? '');
  if (Number.isNaN(last)) return true;
  return now.getTime() - last < RETRY_COOLDOWN_H * 3600 * 1000;
}

export interface RunNightShiftOptions {
  until?: Date;
  maxBatches?: number;
  dryRun?: boolean;
  /** Try every batch without an open PR again, including ones that failed or were rejected before. */
  retryAll?: boolean;
  /** Only plan batches whose key contains this text (for a targeted test run started by hand). */
  only?: string;
  /** A backup schedule slot: run only if no shift started in the last BACKUP_GAP_MIN minutes. */
  backupSlot?: boolean;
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

/**
 * A git worktree has no node_modules, so the target's tests cannot run in it.
 * Link the main checkout's node_modules into the worktree and make git ignore
 * the link (a "/node_modules/" pattern does not match a symlink).
 */
export function linkDependencies(targetDir: string, worktreeDir: string): void {
  const source = path.join(targetDir, 'node_modules');
  const link = path.join(worktreeDir, 'node_modules');
  if (!fs.existsSync(source) || fs.existsSync(link)) return;
  fs.symlinkSync(source, link, 'dir');
  const exclude = path.join(targetDir, '.git', 'info', 'exclude');
  const current = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
  if (!current.split('\n').includes('node_modules')) {
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    fs.appendFileSync(exclude, `${current.endsWith('\n') || current === '' ? '' : '\n'}node_modules\n`);
  }
}

export function createBatchDeps(
  ctx: NightCrewContext,
  defaultBranch: string,
  currentModelRef: { model: string; quotaStopped?: boolean; perMinuteOnly?: boolean },
  getFixerForModel: (modelName: string) => TirionFixer
): BatchWorkflowDeps {
  const { config, git, github, runlog, fixer } = ctx;
  const stateDir = config.STATE_DIR;
  const worktreesDir = path.join(stateDir, 'worktrees');
  // The workflow runner can run a step again (a replay after a step fails). Within one shift, a batch's
  // worktree is prepared once and Tirion fixes it once: a replay must not wipe the fix or spend more requests.
  const prepared = new Map<string, { worktreeDir: string; branch: string }>();
  const fixed = new Map<string, any>();
  const reviewPaced = new Set<string>();
  const repaired = new Set<string>();

  const patchFile = (batch: Batch) => path.join(stateDir, 'patches', `${batch.key.replace(/[^a-zA-Z0-9_-]/g, '_')}.patch`);

  const freshWorktree = async (batch: Batch) => {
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

    await git.createWorktree(branch, worktreeDir, `origin/${defaultBranch}`);
    linkDependencies(config.TARGET_DIR, worktreeDir);
    return { worktreeDir, branch };
  };

  // After a pulled plug, a resumed run is on a new machine: the worktree is gone but the saved patch
  // of Tirion's fix is in the state. Rebuild the worktree and re-apply it instead of fixing again.
  const restoreIfMissing = async (batch: Batch, worktreeDir: string) => {
    if (fs.existsSync(path.join(worktreeDir, '.git'))) return;
    const fresh = await freshWorktree(batch);
    const patch = patchFile(batch);
    if (fs.existsSync(patch) && fs.statSync(patch).size > 0) {
      await git.applyPatch(fresh.worktreeDir, patch);
      runlog.append('fixer', 'worktree_restored', JSON.stringify({ batchKey: batch.key, patch: path.basename(patch) }));
    } else {
      runlog.append('fixer', 'worktree_restored', JSON.stringify({ batchKey: batch.key, patch: null }));
    }
  };

  // A per-minute limit or a busy provider (503) passes in a minute: wait, then run Tirion again on the
  // same batch, at most RATE_LIMIT_RETRIES times. Our code does the waiting (Tirion's own retries stay
  // off), and a daily quota error is never retried: it stops the shift as before.
  const runTirionWithWaits = async (batch: Batch, worktreeDir: string, task?: string) => {
    for (let attempt = 0; ; attempt++) {
      const res = await getFixerForModel(currentModelRef.model).fix(batch, worktreeDir, task);
      const errText = fixErrorText(res.finalText);
      const passing =
        res.status !== 'succeeded' &&
        ((isQuotaError(errText) && isPerMinuteLimit(errText)) || (!isQuotaError(errText) && isProviderBusyError(errText)));
      if (!passing || attempt >= RATE_LIMIT_RETRIES) return res;
      const wait = config.RATE_LIMIT_WAIT_S ?? 65;
      runlog.append('crew', 'rate_wait', `Per-minute limit or busy provider on ${batch.key}; waiting ${wait}s, then retry ${attempt + 1} of ${RATE_LIMIT_RETRIES}`);
      await sleep(wait * 1000);
    }
  };

  const repairOnce = async (batch: Batch, worktreeDir: string, reasons: string[], verify: () => Promise<any>) => {
    const gap = config.REVIEW_GAP_S ?? 0;
    if (gap > 0) {
      runlog.append('crew', 'pacing_wait', `Waiting ${gap}s before Tirion's repair pass (tokens-per-minute limit)`);
      await sleep(gap * 1000);
    }
    runlog.append('fixer', 'repair_started', JSON.stringify({ batchKey: batch.key, reasons }));
    const res = await runTirionWithWaits(batch, worktreeDir, describeRepair(batch, reasons));
    const errText = fixErrorText(res.finalText);
    runlog.append('fixer', 'repair_result', JSON.stringify({
      batchKey: batch.key,
      status: res.status,
      toolCalls: res.toolCalls,
      costUsd: res.costUsd,
      answer: (res.finalText ?? '').slice(0, 300),
      error: tirionError(res.finalText),
    }));
    if (isQuotaError(errText)) {
      currentModelRef.quotaStopped = true;
      if (isPerMinuteLimit(errText)) currentModelRef.perMinuteOnly = true;
      runlog.append('tirion', 'quota_stop', `Rate-limit/quota error in the repair pass of ${batch.key}; stopping the shift with no retry`);
      throw new Error('Rate-limit/quota error; shift stopped, batch left for a later run');
    }
    try {
      await git.savePatch(worktreeDir, patchFile(batch), `origin/${defaultBranch}`);
    } catch (err: any) {
      runlog.append('fixer', 'patch_error', err.message);
    }
    try {
      await git.resetSoft(worktreeDir, `origin/${defaultBranch}`);
    } catch (err: any) {
      runlog.append('verifier', 'reset_error', err.message);
    }
    const verdict = await verify();
    runlog.append('verifier', 'repair_checked', JSON.stringify({ batchKey: batch.key, ok: verdict.ok, reasons: verdict.reasons }));
    return verdict;
  };

  return {
    prepare: async (batch: Batch) => {
      const already = prepared.get(batch.key);
      if (already) {
        runlog.append('fixer', 'prepare_reused', JSON.stringify({ batchKey: batch.key }));
        return already;
      }
      const { worktreeDir, branch } = await freshWorktree(batch);
      // Keep the batch (with its issues) beside the patch, so a resumed run on a new machine has it.
      fs.mkdirSync(path.dirname(patchFile(batch)), { recursive: true });
      fs.writeFileSync(patchFile(batch).replace(/\.patch$/, '.batch.json'), JSON.stringify(batch), 'utf-8');
      prepared.set(batch.key, { worktreeDir, branch });
      return { worktreeDir, branch };
    },

    fix: async (batch: Batch, worktreeDir: string) => {
      const earlier = fixed.get(batch.key);
      if (earlier) {
        runlog.append('fixer', 'fix_reused', JSON.stringify({ batchKey: batch.key, status: earlier.status }));
        return earlier;
      }
      // One free model only. On a rate-limit/quota error: no retry, no model switch; the shift stops.
      const res = await runTirionWithWaits(batch, worktreeDir);
      // Judge rate limits on Tirion's error message only: its full result JSON holds token counts and
      // other numbers that can contain "429" by chance.
      const errText = fixErrorText(res.finalText);

      if (isQuotaError(errText)) {
        currentModelRef.quotaStopped = true;
        if (isPerMinuteLimit(errText)) currentModelRef.perMinuteOnly = true;
        runlog.append('tirion', 'quota_stop', `Rate-limit/quota error on batch ${batch.key}; stopping the shift with no retry`);
      }

      runlog.append('fixer', 'fix_result', JSON.stringify({
        batchKey: batch.key,
        status: res.status,
        model: currentModelRef.model,
        toolCalls: res.toolCalls,
        costUsd: res.costUsd,
        answer: (res.finalText ?? '').slice(0, 300),
        error: tirionError(res.finalText),
      }));
      fixed.set(batch.key, res);
      if (!currentModelRef.quotaStopped) {
        try {
          await git.savePatch(worktreeDir, patchFile(batch), `origin/${defaultBranch}`);
        } catch (err: any) {
          runlog.append('fixer', 'patch_error', err.message);
        }
      }
      if (currentModelRef.quotaStopped) {
        // Spent quota: the reviewer must not spend another request, and the batch is not the fixer's fault.
        throw new Error('Rate-limit/quota error; shift stopped, batch left for a later run');
      }
      if (!currentModelRef.quotaStopped && res.status !== 'succeeded' && isProviderBusyError(errText)) {
        // Busy provider (not a spent quota): no retry now. Fail the batch so a later run tries it again,
        // instead of letting the reviewer reject it for good.
        runlog.append('fixer', 'provider_busy', JSON.stringify({ batchKey: batch.key }));
        throw new Error('Provider busy (503/overloaded); batch left for a later run');
      }
      return res;
    },

    check: async (batch: Batch, worktreeDir: string) => {
      await restoreIfMissing(batch, worktreeDir);
      // Tirion sometimes commits its fix; fold any such commits back into staged changes so the
      // checks see the whole diff against the base branch.
      try {
        await git.resetSoft(worktreeDir, `origin/${defaultBranch}`);
      } catch (err: any) {
        runlog.append('verifier', 'reset_error', err.message);
      }
      const verify = () =>
        verifyBatch({
          batch,
          git,
          worktreeDir,
          exec: ctx.exec,
          testCommand: config.TEST_COMMAND,
          typecheckCommand: config.TYPECHECK_COMMAND ?? '',
          coverage: config.TEST_COVERAGE ?? '',
        });
      let verdict = await verify();
      // One repair pass: when only tests or coverage failed, hand the check output back to Tirion once,
      // in the same worktree, then check again. Never after a quota stop.
      if (!verdict.ok && isRepairable(verdict.reasons) && !repaired.has(batch.key) && !currentModelRef.quotaStopped) {
        repaired.add(batch.key);
        verdict = await repairOnce(batch, worktreeDir, verdict.reasons, verify);
      }
      await paceBeforeReview(config.REVIEW_GAP_S ?? 0, verdict.ok, batch.key, reviewPaced, runlog, sleep);
      // The reviewer agent judges the real diff, not Tirion's description of it.
      let diff = '';
      try {
        diff = await git.diffText(worktreeDir);
      } catch (err: any) {
        runlog.append('verifier', 'diff_error', err.message);
      }
      return { ...verdict, diff };
    },

    publish: async (batch: Batch, worktreeDir: string, branch: string, prBody: string) => {
      await restoreIfMissing(batch, worktreeDir);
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
          base: defaultBranch,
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

export function applyBatchOutcome(ledger: any, stats: NightShiftStats, key: string, output: any): void {
  const parsed = typeof output === 'string' ? JSON.parse(output || '{}') : (output || {});
  const reason = parsed.reason || '';
  if (parsed.published) {
    ledger.upsert({
      key,
      status: 'pr_opened',
      prNumber: parsed.number,
      prUrl: parsed.url,
    });
    stats.succeeded++;
    stats.prsOpened++;
  } else if (reason.startsWith('REJECT') || reason.toLowerCase().includes('rejected') || reason.toLowerCase().includes('reject')) {
    ledger.upsert({
      key,
      status: 'rejected',
      reason,
    });
    stats.rejected++;
  } else if (isQuotaError(reason) || isProviderBusyError(reason)) {
    // A spent quota or a busy provider is not the batch's fault: give the attempt back so a later run tries it again.
    const attempts = Math.max(0, (ledger.get?.(key)?.attempts ?? 1) - 1);
    ledger.upsert({ key, status: 'failed', reason, attempts });
    stats.failed++;
  } else {
    ledger.upsert({
      key,
      status: 'failed',
      reason: reason || 'Workflow execution failed',
    });
    stats.failed++;
  }
}

export async function runNightShift(
  ctx: NightCrewContext,
  { until, maxBatches = 20, dryRun = false, retryAll = false, only, backupSlot = false }: RunNightShiftOptions = {}
): Promise<{ stats: NightShiftStats; batchesAttempted: number }> {
  const { config, sonar, github, git, ledger, runlog, checkpoints, scoutAgent, now } = ctx;
  if (backupSlot && skipBackupSlot(runlog, now())) return idleShift();
  const defaultBranch = await git.defaultBranch();

  // Say what started the shift, so the Morning Report can tell scheduled runs from runs started by hand.
  runlog.append('crew', 'shift_started', `Night shift started (${process.env.GITHUB_EVENT_NAME || 'local'})`);

  const quotaTz = quotaDayTimeZone(parseModelList(config.NIGHT_CREW_MODELS)[0]);
  if (quotaStoppedToday(config.STATE_DIR, now(), quotaTz)) {
    runlog.append('crew', 'quota_stopped', 'A rate-limit/quota error already stopped today\'s shift; making no model calls until the provider quota resets');
    const stopped: NightShiftStats = { issuesFound: 0, batchesPlanned: 0, batchesAttempted: 0, succeeded: 0, rejected: 0, failed: 0, prsOpened: 0 };
    return { stats: stopped, batchesAttempted: 0 };
  }

  // a. sweep stale Tirion sessions
  try {
    const swept = await ctx.fixer.sweepStaleSessions();
    runlog.append('crew', 'sweep_stale', `Swept ${swept} stale Tirion sessions`);
  } catch (err: any) {
    runlog.append('crew', 'sweep_stale_error', err.message);
  }

  ledger.load();

  // Model reference for rotation and fixer map
  const modelList = parseModelList(config.NIGHT_CREW_MODELS);
  const router = createCrewRouter(modelList);
  const currentModelRef: { model: string; quotaStopped?: boolean; perMinuteOnly?: boolean } = { model: modelList[0] };
  const fixerMap = new Map<string, TirionFixer>();
  const createdFixers = new Set<TirionFixer>();

  function getFixerForModel(modelName: string): TirionFixer {
    if (modelName === modelList[0]) {
      return ctx.fixer;
    }
    let f = fixerMap.get(modelName);
    if (!f) {
      const profile = tirionProfile({
        bin: config.TIRION_BIN,
        timeoutS: config.TIRION_TIMEOUT_S,
        model: tirionModelName(modelName),
        providerProfile: tirionProviderProfile(modelName),
        env: tirionEnv(config),
      });
      const safeModelName = modelName.replace(/[^a-zA-Z0-9]/g, '-');
      f = new TirionFixer({
        storePath: path.join(config.STATE_DIR, 'sessions'),
        supervisorId: `night-crew-${safeModelName}`,
        profile,
      });
      fixerMap.set(modelName, f);
      createdFixers.add(f);
      // Sweeping stale sessions for new fixer
      f.sweepStaleSessions().catch(err => runlog.append('crew', 'sweep_stale_error', `Error for ${modelName}: ${err.message}`));
    }
    return f;
  }

  // Also dispose all fixers at end of shift (via finally or at return points)
  const deps = createBatchDeps(ctx, defaultBranch, currentModelRef, getFixerForModel);

  const agents = createCrewAgents(router.id);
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

  const handledKeys = new Set<string>();

  // b. Resume first: for every checkpoint thread whose ledger entry is not terminal (pr_opened, rejected), call runBatch to finish it
  const threads = checkpoints.threads();
  for (const threadId of threads) {
    const entry = ledger.get(threadId);
    if (!entry || (entry.status !== 'fixing' && entry.status !== 'verifying')) {
      checkpoints.delete(threadId);
      continue;
    }
    {
      handledKeys.add(threadId);
      // Find batch or construct dummy batch from entry
      const savedBatch = path.join(config.STATE_DIR, 'patches', `${threadId.replace(/[^a-zA-Z0-9_-]/g, '_')}.batch.json`);
      const batch: Batch = fs.existsSync(savedBatch)
        ? JSON.parse(fs.readFileSync(savedBatch, 'utf-8'))
        : { key: threadId, rule: entry?.rule || 'unknown', file: entry?.file || 'unknown', issues: [] };
      runlog.append('crew', 'resumed', `Resuming thread ${threadId}`);
      ledger.upsert({ key: threadId, status: 'fixing' });

      try {
        batchesAttempted++;
        stats.batchesAttempted = batchesAttempted;
        const run = await runBatch({
          app,
          workflow,
          batch,
          store: checkpoints,
          log: (ev: any) => logWorkflowEvent(runlog, ev),
        });
        const output = runFailure(run) || (await run.output) || run.result;
        applyBatchOutcome(ledger, stats, threadId, output);
      } catch (err: any) {
        applyBatchOutcome(ledger, stats, threadId, { reason: err.message });
      }
    }
  }

  // c. Scout: sonar.listOpenIssues, planBatches skipping ledger keys that have a PR or MAX_BATCH_ATTEMPTS attempts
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
  runlog.append('scout', 'issues_listed', describeIssues(issues));

  // Before the head filter fix, a batch could record another batch's open PR as its own. With retryAll,
  // every later claimant of a PR number already claimed by an earlier batch is tried again.
  const wronglyClaimedPr = new Set<string>();
  const firstClaim = new Map<number, string>();
  for (const e of [...ledger.list()].sort((a: any, b: any) => String(a.updatedAt).localeCompare(String(b.updatedAt)))) {
    if (e.status !== 'pr_opened' || typeof e.prNumber !== 'number') continue;
    if (firstClaim.has(e.prNumber)) wronglyClaimedPr.add(e.key);
    else firstClaim.set(e.prNumber, e.key);
  }

  const plannedBatches = planBatches(issues, {
    maxBatches,
    // Failed and rejected batches get another try (Tirion's next attempt often differs, and it now
    // sees the last rejection reason), so the crew doesn't run out of work after a few bad tries.
    skip: (key: string) =>
      (!!only && !key.includes(only)) ||
      shouldSkipBatch(ledger.get(key), { retryAll, wronglyClaimed: wronglyClaimedPr.has(key), now: now() }),
    tries: (b) => triesWithoutPr(ledger.list(), b),
  });
  for (const b of plannedBatches) {
    const entry = ledger.get(b.key);
    if (entry && entry.status !== 'pr_opened' && entry.reason) b.previousRejection = entry.reason;
  }
  if (plannedBatches.length === 0) {
    runlog.append('scout', 'queue_empty', `No batch to try: every open issue has a PR or is resting after ${MAX_BATCH_ATTEMPTS} attempts`);
  }

  stats.batchesPlanned = plannedBatches.length;

  // Run scout agent on the plan JSON and log its night plan text
  const planSummary = plannedBatches.map((b) => ({
    rule: b.rule,
    file: b.file,
    issueCount: b.issues.length,
    severity: b.issues[0]?.severity || 'MAJOR',
  }));

  // An empty plan needs no model request.
  if (planSummary.length > 0) try {
    const scoutRunContent = await runCrewAgent(ctx, scoutAgent, JSON.stringify(planSummary));
    runlog.append('scout', 'night_plan', scoutRunContent);
  } catch (err: any) {
    runlog.append('scout', 'night_plan_error', err.message);
    if (isQuotaError(err.message)) {
      currentModelRef.quotaStopped = true;
      runlog.append('crew', 'quota_stop', 'Rate-limit/quota error from the scout; stopping the shift with no retry');
    }
  }

  if (dryRun) {
    ledger.save();
    runlog.append('crew', 'shift_ended', 'Dry run ended after planning');
    return { stats, batchesAttempted };
  }

  // d. For each batch while now() < until (stop with "out_of_time" when less than 12 minutes remain)
  const untilDate = until || new Date(now().getTime() + 50 * 60 * 1000); // 50 minutes from now matching Actions schedule and job limit

  let firstBatch = true;
  for (const batch of plannedBatches) {
    if (handledKeys.has(batch.key)) continue;

    if (currentModelRef.quotaStopped) {
      runlog.append('crew', 'quota_stopped', 'Shift stopped after a rate-limit/quota error');
      break;
    }

    // Slow pacing for the free tier: wait between batches.
    if (!firstBatch && config.BATCH_GAP_S > 0) {
      const gapMs = config.BATCH_GAP_S * 1000;
      if (untilDate.getTime() - now().getTime() - gapMs < 12 * 60 * 1000) {
        runlog.append('crew', 'out_of_time', 'No time left for another paced batch, stopping shift');
        break;
      }
      runlog.append('crew', 'pacing_wait', `Waiting ${config.BATCH_GAP_S}s before the next batch`);
      await sleep(gapMs);
    }
    firstBatch = false;

    const timeLeftMs = untilDate.getTime() - now().getTime();
    const twelveMinutesMs = 12 * 60 * 1000;
    if (timeLeftMs < twelveMinutesMs) {
      runlog.append('crew', 'out_of_time', 'Less than 12 minutes remain, stopping shift');
      break;
    }

    batchesAttempted++;
    stats.batchesAttempted = batchesAttempted;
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
        log: (ev: any) => logWorkflowEvent(runlog, ev),
      });

      const output = runFailure(run) || (await run.output) || run.result;
      applyBatchOutcome(ledger, stats, batch.key, output);
      if (isQuotaError(String((output as any)?.reason ?? ''))) currentModelRef.quotaStopped = true;
    } catch (err: any) {
      applyBatchOutcome(ledger, stats, batch.key, { reason: err.message });
      if (isQuotaError(err.message)) currentModelRef.quotaStopped = true;
    }
  }

  if (currentModelRef.quotaStopped && currentModelRef.perMinuteOnly) {
    // A per-minute limit: this shift stopped with no retry, but the daily quota is not spent, so the
    // next scheduled run (over an hour later) may try again.
    runlog.append('crew', 'quota_per_minute', 'Per-minute rate limit hit; shift stopped, no daily stop marker');
  } else if (currentModelRef.quotaStopped) {
    const file = writeQuotaStop(config.STATE_DIR, now(), quotaTz);
    runlog.append('crew', 'quota_marker', `Wrote ${path.basename(file)}; later runs today make no model calls`);
  }

  // e. Always save the ledger, dispose fixers, log "shift_ended" with stats, and return {stats, batchesAttempted}
  ledger.save();
  for (const f of createdFixers) {
    try {
      await f.dispose();
    } catch {
      // ignore
    }
  }
  runlog.append('crew', 'shift_ended', JSON.stringify(stats));

  return { stats, batchesAttempted };
}

/** Marks today (UTC, OpenRouter's quota day) as stopped, so later scheduled runs make no model calls until tomorrow. */
/** The provider's quota day (YYYY-MM-DD) in its reset time zone. */
export function quotaDay(at: Date, timeZone = 'UTC'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export function writeQuotaStop(stateDir: string, at: Date = new Date(), timeZone = 'UTC'): string {
  const file = path.join(stateDir, `quota-stop-${quotaDay(at, timeZone)}`);
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(file, `${at.toISOString()}\n`);
  return file;
}

export function quotaStoppedToday(stateDir: string, at: Date = new Date(), timeZone = 'UTC'): boolean {
  return fs.existsSync(path.join(stateDir, `quota-stop-${quotaDay(at, timeZone)}`));
}

/** Logs the workflow events that show its path: steps starting, finishing or failing, and the run's end. */
export function logWorkflowEvent(runlog: { append(agent: string, event: string, detail: string): void }, ev: any): void {
  const kind = ev?.kind;
  if (typeof kind !== 'string' || kind === 'workflow.checkpointed' || kind === 'workflow.superstep.started') return;
  const step = ev.stepId ?? ev.nodeId ?? ev.step?.id ?? ev.node?.id;
  const error = ev.error?.message ?? (typeof ev.error === 'string' ? ev.error : undefined);
  runlog.append('crew', 'workflow_event', JSON.stringify({ kind, step, superstep: ev.superstep, attempt: ev.attempt, status: ev.step?.status ?? ev.status, error }));
}

/** The provider error Tirion reported in its result JSON, if any (full text, for the runlog). */
/** The error part of a fixer result: Tirion's error field for a result JSON, else the plain text. */
export function fixErrorText(finalText: string | undefined): string {
  if (!finalText) return '';
  if (finalText.includes('"schema_version"')) return tirionError(finalText) ?? '';
  return finalText;
}

export function tirionError(finalText: string | undefined): string | undefined {
  if (!finalText) return undefined;
  const start = finalText.indexOf('{');
  if (start < 0) return undefined;
  try {
    const parsed = JSON.parse(finalText.slice(start));
    return typeof parsed?.error === 'string' ? parsed.error.slice(0, 1500) : undefined;
  } catch {
    const m = /"error"\s*:\s*"([^"]{0,1500})/.exec(finalText);
    return m ? m[1] : undefined;
  }
}

/** True when a quota error names only a per-minute limit (Gemini quota ids say PerMinute). */
// Wait once per batch between passing checks and the reviewer, so Tirion's tokens and the reviewer's
// don't land in the same minute of the free tier's tokens-per-minute limit.
export async function paceBeforeReview(
  gapS: number,
  checksPassed: boolean,
  key: string,
  paced: Set<string>,
  runlog: { append: (agent: string, event: string, detail: string) => void },
  wait: (ms: number) => Promise<void>
): Promise<boolean> {
  if (!checksPassed || gapS <= 0 || paced.has(key)) return false;
  paced.add(key);
  runlog.append('crew', 'pacing_wait', `Waiting ${gapS}s before the reviewer (tokens-per-minute limit)`);
  await wait(gapS * 1000);
  return true;
}

// A failed workflow run has no output; keep its error so the ledger and quota guard see the real cause.
export function runFailure(run: any): { reason: string } | undefined {
  if (run?.error) return { reason: String(run.error?.message ?? run.error) };
  if (run?.status !== 'failed') return undefined;
  const failedStep = [...(run.steps ?? [])].reverse().find((s: any) => s?.error);
  return { reason: String(failedStep?.error ?? run.statusReason ?? 'Workflow execution failed') };
}

export function isPerMinuteLimit(text: string | undefined): boolean {
  if (!text) return false;
  // Google writes it either as a quota id ("...PerMinute-FreeTier") or in words ("tokens per minute limit").
  return /per[\s_-]?minute/i.test(text) && !/per[\s_-]?day/i.test(text);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
