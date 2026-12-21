import test from "node:test";
import assert from "node:assert";
import { shouldSkipBatch, MAX_BATCH_ATTEMPTS, MAX_TOTAL_ATTEMPTS, RETRY_COOLDOWN_H } from "../src/crew/night.js";

const now = new Date("2026-12-21T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600 * 1000).toISOString();

test("shouldSkipBatch: new and lightly tried batches run, PRs are skipped", () => {
  assert.strictEqual(shouldSkipBatch(undefined, { now }), false);
  assert.strictEqual(shouldSkipBatch({ status: "rejected", attempts: 1, updatedAt: hoursAgo(0) }, { now }), false);
  assert.strictEqual(shouldSkipBatch({ status: "pr_opened", attempts: 1 }, { now }), true);
  assert.strictEqual(shouldSkipBatch({ status: "pr_opened", attempts: 1 }, { now, retryAll: true, wronglyClaimed: true }), false);
});

test("shouldSkipBatch: after the attempt cap a batch rests, then gets more tries up to the total cap", () => {
  const capped = { status: "rejected", attempts: MAX_BATCH_ATTEMPTS };
  assert.strictEqual(shouldSkipBatch({ ...capped, updatedAt: hoursAgo(RETRY_COOLDOWN_H - 1) }, { now }), true);
  assert.strictEqual(shouldSkipBatch({ ...capped, updatedAt: hoursAgo(RETRY_COOLDOWN_H + 1) }, { now }), false);
  assert.strictEqual(shouldSkipBatch({ ...capped, updatedAt: "not a date" }, { now }), true);
  assert.strictEqual(shouldSkipBatch({ status: "failed", attempts: MAX_TOTAL_ATTEMPTS, updatedAt: hoursAgo(100) }, { now }), true);
  assert.strictEqual(shouldSkipBatch({ status: "failed", attempts: MAX_TOTAL_ATTEMPTS, updatedAt: hoursAgo(100) }, { now, retryAll: true }), false);
});

test("shiftStartedRecently: a backup slot runs only when the main slot was missed", async () => {
  const { shiftStartedRecently } = await import("../src/crew/night.js");
  const log = [{ ts: "2026-12-21T08:05:00Z", event: "shift_started" }, { ts: "2026-12-21T08:06:00Z", event: "shift_ended" }];
  assert.strictEqual(shiftStartedRecently(log, new Date("2026-12-21T08:45:00Z"), 60), true);
  assert.strictEqual(shiftStartedRecently(log, new Date("2026-12-21T09:10:00Z"), 60), false);
  assert.strictEqual(shiftStartedRecently([], new Date("2026-12-21T08:45:00Z"), 60), false);
});

test("runNightShift on a backup slot exits without work when the main slot already ran", async () => {
  const { runNightShift } = await import("../src/crew/night.js");
  const events: string[] = [];
  const ctx: any = {
    config: { STATE_DIR: "/nonexistent" },
    git: { defaultBranch: async () => "main" },
    runlog: { read: () => [{ ts: "2026-12-21T08:05:00Z", event: "shift_started" }], append: (_a: string, e: string) => events.push(e) },
    now: () => new Date("2026-12-21T08:45:00Z"),
  };
  const res = await runNightShift(ctx, { backupSlot: true });
  assert.strictEqual(res.batchesAttempted, 0);
  assert.deepStrictEqual(events, ["backup_skipped"]);
});
