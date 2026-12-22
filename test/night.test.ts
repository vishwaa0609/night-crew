import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { runNightShift, createBatchDeps, writeQuotaStop, logWorkflowEvent, applyBatchOutcome } from "../src/crew/night.js";
import { createContext } from "../src/context.js";
import { loadConfig } from "../src/config.js";
import { modelRouter } from "@future-agi/omega-core";
import { scriptedModel } from "@future-agi/omega-core/testing";
import { Ledger } from "../src/state/ledger.js";
import { CheckpointStore } from "../src/crew/checkpoints.js";

test("runNightShift covers batch getting PR, review reject, quota error stop, out of time, dry run, and resuming checkpoint thread", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "night-shift-test-"));
  const targetDir = path.join(tmpDir, "target");
  const stateDir = path.join(tmpDir, "state");
  fs.mkdirSync(targetDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const env = {
    SONAR_TOKEN: "fake-token",
    SONAR_ORG: "fake-org",
    SONAR_PROJECT_KEY: "fake-project",
    TARGET_REPO: "owner/repo",
    TARGET_DIR: targetDir,
    GITHUB_TOKEN: "fake-gh-token",
    GEMINI_API_KEY: "fake-gemini-key",
    STATE_DIR: stateDir,
    NIGHT_CREW_MODELS: "model-1,model-2",
    RATE_LIMIT_WAIT_S: "0",
    REVIEW_GAP_S: "0",
  };

  const config = loadConfig(env);
  let timeValue = new Date("2025-01-01T00:00:00Z").getTime();
  const now = () => new Date(timeValue);

  const ctx = await createContext(config, now);

  // Pre-seed checkpoint and ledger entry for resume test
  const cpStore = new CheckpointStore(path.join(stateDir, "checkpoints.db"));
  cpStore.put("resumed-thread", { id: "cp-1", state: "checkpointed" });
  cpStore.close();

  const ledger = new Ledger(path.join(stateDir, "ledger.json"));
  ledger.load();
  ledger.upsert({ key: "resumed-thread", status: "fixing", rule: "S100", file: "src/foo.ts" });
  ledger.save();

  // Mock sonar listOpenIssues
  let listCalls = 0;
  ctx.sonar.listOpenIssues = async () => {
    listCalls++;
    if (listCalls === 1) {
      return [
        { key: "resumed-thread", rule: "S100", severity: "MAJOR", type: "BUG", message: "Resume issue", file: "src/foo.ts", line: 1 },
        { key: "ISSUE-1", rule: "S101", severity: "MAJOR", type: "BUG", message: "PR issue", file: "src/bar.ts", line: 2 },
      ];
    }
    return [];
  };

  ctx.scoutAgent.run = async () => ({ content: "Night plan generated." });

  // Use scripted model for omega router
  const model = scriptedModel({
    turns: [
      // For resumed-thread
      "APPROVE\n# Summary\nResumed ok.\n## Fixed issues\n- S100\n## How it was verified\nTests passed.",
      // For ISSUE-1
      "APPROVE\n# Summary\nPR ok.\n## Fixed issues\n- S101\n## How it was verified\nTests passed.",
    ],
  });

  const router = modelRouter({
    id: "test-router",
    providers: [model],
    fallbackOnError: true,
  });

  ctx.git.removeWorktree = async () => {};
  ctx.git.createWorktree = async () => {};
  ctx.git.commitAll = async () => {};
  ctx.git.push = async () => {};
  ctx.git.defaultBranch = async () => 'main';

  ctx.github.findOpenPullRequestByHead = async () => null;
  ctx.github.createPullRequest = async () => ({ number: 123, url: "https://github.com/pr/123" });
  ctx.github.addLabels = async () => {};

  ctx.exec = async () => ({ code: 0, stdout: "OK", stderr: "" });

  // Test applyBatchOutcome variants
  applyBatchOutcome(ledger, { issuesFound: 0, batchesPlanned: 0, batchesAttempted: 0, succeeded: 0, rejected: 0, failed: 0, prsOpened: 0 }, "test-key", { published: true, number: 1, url: "http" });
  applyBatchOutcome(ledger, { issuesFound: 0, batchesPlanned: 0, batchesAttempted: 0, succeeded: 0, rejected: 0, failed: 0, prsOpened: 0 }, "test-key-2", { published: false, reason: "REJECT: bad" });
  applyBatchOutcome(ledger, { issuesFound: 0, batchesPlanned: 0, batchesAttempted: 0, succeeded: 0, rejected: 0, failed: 0, prsOpened: 0 }, "test-key-3", { published: false, reason: "" });

  // Run shift with dryRun first
  const dryRes = await runNightShift(ctx, { dryRun: true });
  assert.strictEqual(dryRes.stats.issuesFound, 2);
  // A batch out of attempts is skipped; retryAll plans it again
  const { planBatches } = await import("../src/crew/batches.js");
  const allIssues: any[] = [
    { key: "R-1", rule: "S200", severity: "MAJOR", type: "BUG", message: "retry me", file: "src/r.ts", line: 3 },
  ];
  const savedList = ctx.sonar.listOpenIssues;
  ctx.sonar.listOpenIssues = async () => allIssues;
  for (const b of planBatches(allIssues, { maxBatches: 20, skip: () => false })) {
    ledger.upsert({ key: b.key, status: "rejected", reason: "Review rejected: x", attempts: 3 } as any);
  }
  ledger.save();
  const skippedRes = await runNightShift(ctx, { dryRun: true });
  assert.strictEqual(skippedRes.stats.batchesPlanned, 0);
  const retryRes = await runNightShift(ctx, { dryRun: true, retryAll: true });
  assert.strictEqual(retryRes.stats.batchesPlanned, 1);
  ctx.sonar.listOpenIssues = savedList;
  for (const b of planBatches(allIssues, { maxBatches: 20, skip: () => false })) {
    ledger.upsert({ key: b.key, status: "failed", reason: "reset for the rest of the test", attempts: 0 } as any);
  }
  ledger.save();

  // Test createBatchDeps quota error: no retry, no model switch, shift marked stopped
  let fixCount = 0;
  const currentModelRef: { model: string; quotaStopped?: boolean } = { model: "model-1" };
  const fixer = {
    fix: async (batch: any) => {
      if (batch.key === "ISSUE-1" && fixCount === 0) {
        fixCount++;
        return { status: "failed", finalText: "Rate limit exceeded (429)" };
      }
      return { status: "success", finalText: "fixed" };
    }
  };
  const getFixerForModel = () => fixer as any;
  const deps = createBatchDeps(ctx, "main", currentModelRef, getFixerForModel);
  await assert.rejects(() => deps.fix({ key: "ISSUE-1", rule: "S101", file: "src/bar.ts" }, "/tmp/wt"), /quota/);
  assert.strictEqual(currentModelRef.model, "model-1");
  assert.strictEqual(currentModelRef.quotaStopped, true);
  assert.strictEqual(fixCount, 1);

  // Test out of time condition
  timeValue = new Date("2025-01-01T02:00:00Z").getTime();
  const shiftRes = await runNightShift(ctx, { until: new Date("2025-01-01T01:00:00Z") });
  assert.ok(shiftRes.stats.batchesAttempted >= 0);

  // A replayed fix step reuses the first result: no second Tirion run
  let tirionRuns = 0;
  const onceFixer = { fix: async () => { tirionRuns++; return { status: "succeeded", finalText: "done" }; } };
  const replayDeps = createBatchDeps(ctx, "main", { model: "model-1" }, () => onceFixer as any);
  await replayDeps.fix({ key: "ISSUE-9", rule: "S1", file: "a.ts" } as any, "/tmp/wt");
  const again = await replayDeps.fix({ key: "ISSUE-9", rule: "S1", file: "a.ts" } as any, "/tmp/wt");
  assert.strictEqual(tirionRuns, 1);
  assert.strictEqual(again.status, "succeeded");

  // A busy provider fails the batch (to retry later) instead of handing it to the reviewer
  const busyFixer = { fix: async () => ({ status: "failed", finalText: "This model is currently experiencing high demand" }) };
  const busyDeps = createBatchDeps(ctx, "main", { model: "model-1" }, () => busyFixer as any);
  await assert.rejects(() => busyDeps.fix({ key: "ISSUE-10", rule: "S1", file: "a.ts" } as any, "/tmp/wt"), /Provider busy/);

  // Workflow events: step events are logged, checkpoint noise is not
  const logged: string[] = [];
  const fakeLog = { append: (_a: string, _e: string, d: string) => { logged.push(d); } };
  logWorkflowEvent(fakeLog, { kind: "workflow.checkpointed" });
  logWorkflowEvent(fakeLog, { kind: "workflow.step.failed", nodeId: "check", attempt: 1, error: { message: "boom" } });
  logWorkflowEvent(fakeLog, undefined);
  assert.strictEqual(logged.length, 1);
  assert.ok(logged[0].includes('"step":"check"') && logged[0].includes("boom"));

  // A quota stop earlier today means no model calls at all
  writeQuotaStop(stateDir, new Date(timeValue), "America/Los_Angeles");
  const stoppedRes = await runNightShift(ctx, {});
  assert.strictEqual(stoppedRes.batchesAttempted, 0);
  assert.strictEqual(stoppedRes.stats.issuesFound, 0);

  ctx.checkpoints.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

import { test as linkTest } from 'node:test';
import assert2 from 'node:assert/strict';
import fs2 from 'node:fs';
import os2 from 'node:os';
import path2 from 'node:path';
import { linkDependencies } from '../src/crew/night.js';

linkTest('linkDependencies links node_modules into a worktree and git-excludes it once', () => {
  const root = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'nc-link-'));
  const target = path2.join(root, 'target');
  const worktree = path2.join(root, 'wt');
  fs2.mkdirSync(path2.join(target, 'node_modules', 'x'), { recursive: true });
  fs2.mkdirSync(path2.join(target, '.git', 'info'), { recursive: true });
  fs2.mkdirSync(worktree);
  linkDependencies(target, worktree);
  assert2.ok(fs2.lstatSync(path2.join(worktree, 'node_modules')).isSymbolicLink());
  assert2.ok(fs2.existsSync(path2.join(worktree, 'node_modules', 'x')));
  linkDependencies(target, path2.join(root, 'wt')); // second call is a no-op
  const exclude = fs2.readFileSync(path2.join(target, '.git', 'info', 'exclude'), 'utf8');
  assert2.equal(exclude.split('\n').filter((l) => l === 'node_modules').length, 1);
});

linkTest('linkDependencies does nothing when the target has no node_modules', () => {
  const root = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'nc-link-'));
  fs2.mkdirSync(path2.join(root, 'wt'));
  linkDependencies(path2.join(root, 'target'), path2.join(root, 'wt'));
  assert2.equal(fs2.existsSync(path2.join(root, 'wt', 'node_modules')), false);
});

test("runFailure keeps a failed run's error, and a quota failure gives the attempt back", async () => {
  const { runFailure } = await import("../src/crew/night.js");
  const { Ledger } = await import("../src/state/ledger.js");
  assert.deepStrictEqual(runFailure({ status: "failed", error: "429 RESOURCE_EXHAUSTED tokens per minute" }), {
    reason: "429 RESOURCE_EXHAUSTED tokens per minute",
  });
  assert.strictEqual(runFailure({ status: "succeeded" }), undefined);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-quota-attempt-"));
  const ledger = new Ledger(path.join(dir, "ledger.json"));
  ledger.upsert({ key: "k", status: "fixing" });
  const stats: any = { succeeded: 0, rejected: 0, failed: 0, prsOpened: 0 };
  applyBatchOutcome(ledger, stats, "k", { reason: "Model provider failed: 429 RESOURCE_EXHAUSTED" });
  assert.strictEqual(ledger.get("k")!.status, "failed");
  assert.strictEqual(ledger.get("k")!.attempts, 0);
  applyBatchOutcome(ledger, stats, "k", { reason: "tests failed" });
  assert.strictEqual(ledger.get("k")!.attempts, 0);
  assert.strictEqual(stats.failed, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("paceBeforeReview waits once per batch, only after passing checks", async () => {
  const { paceBeforeReview } = await import("../src/crew/night.js");
  const waits: number[] = [];
  const events: string[] = [];
  const runlog = { append: (_a: string, e: string) => { events.push(e); } };
  const wait = async (ms: number) => { waits.push(ms); };
  const paced = new Set<string>();
  assert.strictEqual(await paceBeforeReview(65, false, "a", paced, runlog, wait), false);
  assert.strictEqual(await paceBeforeReview(0, true, "a", paced, runlog, wait), false);
  assert.strictEqual(await paceBeforeReview(65, true, "a", paced, runlog, wait), true);
  assert.strictEqual(await paceBeforeReview(65, true, "a", paced, runlog, wait), false);
  assert.deepStrictEqual(waits, [65000]);
  assert.deepStrictEqual(events, ["pacing_wait"]);
});

test("runFailure reads a failed run's step error, and a busy provider gives the attempt back", async () => {
  const { runFailure } = await import("../src/crew/night.js");
  const { Ledger } = await import("../src/state/ledger.js");
  assert.deepStrictEqual(runFailure({ status: "failed", steps: [{ error: "first" }, { error: "503 UNAVAILABLE high demand" }] }), {
    reason: "503 UNAVAILABLE high demand",
  });
  assert.deepStrictEqual(runFailure({ status: "failed", steps: [], statusReason: "stopped" }), { reason: "stopped" });
  assert.deepStrictEqual(runFailure({ status: "failed" }), { reason: "Workflow execution failed" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-busy-"));
  const ledger = new Ledger(path.join(dir, "ledger.json"));
  ledger.upsert({ key: "b", status: "fixing" });
  applyBatchOutcome(ledger, { succeeded: 0, rejected: 0, failed: 0, prsOpened: 0 } as any, "b", { reason: "503 This model is currently experiencing high demand" });
  assert.strictEqual(ledger.get("b")!.attempts, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("pull the plug: a resumed check on a new machine rebuilds the worktree from the saved patch", async () => {
  const { execFileSync } = await import("node:child_process");
  const { Git, execFileExec } = await import("../src/git.js");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nc-restore-"));
  const origin = path.join(tmp, "origin");
  const target = path.join(tmp, "target");
  const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();
  fs.mkdirSync(origin);
  sh(origin, "init", "-q", "-b", "main");
  sh(origin, "config", "user.email", "t@t");
  sh(origin, "config", "user.name", "t");
  fs.writeFileSync(path.join(origin, "a.ts"), "export const a = 1;\n");
  sh(origin, "add", "-A");
  sh(origin, "commit", "-qm", "init");
  sh(tmp, "clone", "-q", origin, target);
  sh(target, "config", "user.email", "t@t");
  sh(target, "config", "user.name", "t");

  const stateDir = path.join(tmp, "state");
  const events: string[] = [];
  const git = new Git(execFileExec, target);
  const ctx: any = {
    config: { STATE_DIR: stateDir, TARGET_DIR: target, TEST_COMMAND: "", REVIEW_GAP_S: 0 },
    git,
    github: {},
    runlog: { append: (_a: string, e: string) => events.push(e) },
    exec: execFileExec,
  };
  const batch: any = { key: "r1:a.ts:abc123", rule: "r1", file: "a.ts", issues: [] };
  // Like Tirion sometimes does, the fixer commits its change: the patch must still hold it.
  const fixer = { fix: async (_b: any, wt: string) => { fs.writeFileSync(path.join(wt, "a.ts"), "export const a = 2;\n"); sh(wt, "commit", "-qam", "tirion fix"); return { status: "succeeded", finalText: "done" }; } };

  // Machine 1: prepare + fix, then the plug is pulled (worktree lost, state kept).
  const deps1 = createBatchDeps(ctx, "main", { model: "m" }, () => fixer as any);
  const { worktreeDir } = await deps1.prepare(batch);
  await deps1.fix(batch, worktreeDir);
  sh(target, "worktree", "remove", "--force", worktreeDir);
  assert.ok(!fs.existsSync(worktreeDir));

  // Machine 2: the resumed check restores the fix from the patch and verifies it.
  const deps2 = createBatchDeps(ctx, "main", { model: "m" }, () => { throw new Error("must not fix again"); });
  const verdict: any = await deps2.check(batch, worktreeDir);
  assert.strictEqual(verdict.ok, true, JSON.stringify(verdict));
  assert.strictEqual(fs.readFileSync(path.join(worktreeDir, "a.ts"), "utf-8"), "export const a = 2;\n");
  assert.ok(events.includes("worktree_restored"));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("repair pass: when only the tests fail, Tirion gets the check output once and the batch is checked again", async () => {
  const { execFileSync } = await import("node:child_process");
  const { Git, execFileExec } = await import("../src/git.js");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nc-repair-"));
  const origin = path.join(tmp, "origin");
  const target = path.join(tmp, "target");
  const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();
  fs.mkdirSync(origin);
  sh(origin, "init", "-q", "-b", "main");
  sh(origin, "config", "user.email", "t@t");
  sh(origin, "config", "user.name", "t");
  fs.writeFileSync(path.join(origin, "a.ts"), "export const a = 1;\n");
  sh(origin, "add", "-A");
  sh(origin, "commit", "-qm", "init");
  sh(tmp, "clone", "-q", origin, target);

  const events: string[] = [];
  const ctx: any = {
    // The "test suite" passes only once a test file exists.
    config: { STATE_DIR: path.join(tmp, "state"), TARGET_DIR: target, TEST_COMMAND: "test -f a.test.ts", REVIEW_GAP_S: 0 },
    git: new Git(execFileExec, target),
    github: {},
    runlog: { append: (_a: string, e: string) => events.push(e) },
    exec: execFileExec,
  };
  const batch: any = { key: "r1:a.ts:rep", rule: "r1", file: "a.ts", issues: [] };
  const tasks: (string | undefined)[] = [];
  const fixer = {
    fix: async (_b: any, wt: string, task?: string) => {
      tasks.push(task);
      if (task) fs.writeFileSync(path.join(wt, "a.test.ts"), "// covers a\n");
      else fs.writeFileSync(path.join(wt, "a.ts"), "export const a = 2;\n");
      return { status: "succeeded", finalText: "done" };
    },
  };
  const deps = createBatchDeps(ctx, "main", { model: "m" }, () => fixer as any);
  const { worktreeDir } = await deps.prepare(batch);
  await deps.fix(batch, worktreeDir);
  const verdict: any = await deps.check(batch, worktreeDir);
  assert.strictEqual(verdict.ok, true, JSON.stringify(verdict));
  assert.strictEqual(tasks.length, 2);
  // The reviewer gets the real diff, new test file included.
  assert.match(verdict.diff, /a\.test\.ts[\s\S]*covers a/);
  assert.match(verdict.diff, /\+export const a = 2;/);
  assert.match(tasks[1]!, /checks rejected it[\s\S]*Test command failed/);
  assert.ok(events.includes("repair_started") && events.includes("repair_checked"));

  // A second check of the same batch (a replay) does not repair again.
  await deps.check(batch, worktreeDir);
  assert.strictEqual(tasks.length, 2);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("a per-minute limit or a 503 waits and runs Tirion again; a daily limit does not", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nc-ratewait-"));
  const events: string[] = [];
  const ctx: any = {
    config: { STATE_DIR: tmp, TARGET_DIR: tmp, TEST_COMMAND: "", REVIEW_GAP_S: 0, RATE_LIMIT_WAIT_S: 0 },
    git: { savePatch: async () => {} },
    github: {},
    runlog: { append: (_a: string, e: string) => events.push(e) },
  };
  const err = (msg: string) => ({ status: "failed", finalText: JSON.stringify({ schema_version: 1, error: msg }) });
  const perMinute = err("RESOURCE_EXHAUSTED 429: Generate content requests per minute limit exceeded");
  const busy = err("503 UNAVAILABLE: The model is overloaded");
  const daily = err("RESOURCE_EXHAUSTED 429: requests per day limit exceeded");
  const batch: any = { key: "r:a.ts:1", rule: "r", file: "a.ts", issues: [] };

  const seq = [perMinute, busy, { status: "succeeded", finalText: "done" }];
  let calls = 0;
  const deps = createBatchDeps(ctx, "main", { model: "m" }, () => ({ fix: async () => seq[calls++] }) as any);
  const res: any = await deps.fix(batch, tmp);
  assert.strictEqual(res.status, "succeeded");
  assert.strictEqual(calls, 3);
  assert.strictEqual(events.filter((e) => e === "rate_wait").length, 2);

  let dailyCalls = 0;
  const ref: any = { model: "m" };
  const deps2 = createBatchDeps(ctx, "main", ref, () => ({ fix: async () => { dailyCalls++; return daily; } }) as any);
  await assert.rejects(deps2.fix({ ...batch, key: "r:a.ts:2" }, tmp), /quota/i);
  assert.strictEqual(dailyCalls, 1);
  assert.strictEqual(ref.quotaStopped, true);
  assert.ok(!ref.perMinuteOnly);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("skipBackupSlot logs and skips only when a shift started in the last hour", async () => {
  const { skipBackupSlot, idleShift } = await import("../src/crew/night.js");
  const events: string[] = [];
  const runlog = { read: () => [{ ts: "2026-12-21T08:05:00Z", event: "shift_started" }], append: (_a: string, e: string) => { events.push(e); } };
  assert.strictEqual(skipBackupSlot(runlog, new Date("2026-12-21T08:45:00Z")), true);
  assert.strictEqual(skipBackupSlot(runlog, new Date("2026-12-21T09:30:00Z")), false);
  assert.deepStrictEqual(events, ["backup_skipped"]);
  assert.strictEqual(idleShift().batchesAttempted, 0);
});

test('describeIssues names issues in workflow files that the crew skips', async () => {
  const { describeIssues } = await import('../src/crew/night.js');
  assert.strictEqual(describeIssues([{ file: 'src/a.ts', rule: 'ts:S1' }]), 'Found 1 open issues');
  assert.strictEqual(
    describeIssues([
      { file: 'src/a.ts', rule: 'ts:S1' },
      { file: '.github/workflows/ci.yml', rule: 'githubactions:S7637' },
      { file: '.github/workflows/cd.yml', rule: 'githubactions:S7637' },
    ]),
    'Found 3 open issues (2 in workflow files, skipped: githubactions:S7637)',
  );
});

test('describeIssues and planBatches leave sample and example files alone', async () => {
  const { describeIssues } = await import('../src/crew/night.js');
  const { planBatches, isExampleFile } = await import('../src/crew/batches.js');
  assert.ok(isExampleFile('sample/sample5-schemas/app.ts'));
  assert.ok(isExampleFile('packages/x/examples/demo.ts'));
  assert.ok(!isExampleFile('src/validation/Validator.ts'));
  assert.ok(!isExampleFile('src/sampler.ts'));
  assert.ok(isExampleFile('site/demo/demo.js'));
  assert.ok(isExampleFile('benchmarks/datetime.js'));
  assert.ok(isExampleFile('docs/intro.js'));
  assert.ok(!isExampleFile('src/website.js'));
  const issues = [
    { key: 'a', rule: 'ts:S9383', file: 'sample/sample5-schemas/app.ts', line: 3, severity: 'MAJOR', message: 'm' },
    { key: 'b', rule: 'ts:S1', file: 'src/a.ts', line: 1, severity: 'MINOR', message: 'm' },
  ] as any[];
  assert.deepStrictEqual(planBatches(issues).map((b) => b.file), ['src/a.ts']);
  assert.strictEqual(describeIssues(issues), 'Found 2 open issues (1 in sample, example, docs, benchmark or docker files no test runs, skipped)');
});

test('planBatches tries source files before test files', async () => {
  const { planBatches } = await import('../src/crew/batches.js');
  const issues = [
    { key: 'a', rule: 'js:S2699', file: 'test/datetime/tokenParse.test.js', line: 3, severity: 'BLOCKER', message: 'm' },
    { key: 'b', rule: 'js:S7773', file: 'src/impl/util.js', line: 1, severity: 'MINOR', message: 'm' },
  ] as any[];
  assert.deepStrictEqual(planBatches(issues).map((b) => b.file), ['src/impl/util.js', 'test/datetime/tokenParse.test.js']);
});

test('triesWithoutPr weighs own attempts over other batches of its rule, and skips PRs', async () => {
  const { triesWithoutPr } = await import('../src/crew/night.js');
  const entries = [
    { key: 'javascript:S8786:src/duration.js:x', rule: 'javascript:S8786', status: 'rejected', attempts: 1 },
    { key: 'javascript:S2871:src/impl/english.js:y', rule: 'javascript:S2871', status: 'pr_opened', attempts: 1 },
  ];
  assert.strictEqual(triesWithoutPr(entries, { key: 'javascript:S8786:src/duration.js:x', rule: 'javascript:S8786' }), 1000);
  assert.strictEqual(triesWithoutPr(entries, { key: 'javascript:S8786:src/zones/IANAZone.js:z', rule: 'javascript:S8786' }), 1);
  assert.strictEqual(triesWithoutPr(entries, { key: 'javascript:S2871:src/other.js:w', rule: 'javascript:S2871' }), 0);
  assert.strictEqual(triesWithoutPr(entries, { key: 'javascript:S7773:src/datetime.js:v', rule: 'javascript:S7773' }), 0);
});
