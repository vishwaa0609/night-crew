import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { CheckpointStore, saveCheckpoints } from "../src/crew/checkpoints.js";

test("CheckpointStore stores, retrieves, lists threads, and deletes checkpoints", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "checkpoint-test-"));
  const dbPath = path.join(tmpDir, "checkpoints.db");

  const store = new CheckpointStore(dbPath);

  const threadId = "batch-123";
  const cp1 = { id: "cp-1", status: "running", step: "prepare" };
  const cp2 = { id: "cp-2", status: "running", step: "fix" };

  store.put(threadId, cp1);
  store.put(threadId, cp2);
  // Duplicate checkpoint_id should be ignored
  store.put(threadId, cp1);

  const latest = store.latest(threadId);
  assert.deepStrictEqual(latest, cp2);

  const threads = store.threads();
  assert.deepStrictEqual(threads, [threadId]);

  store.delete(threadId);
  assert.strictEqual(store.latest(threadId), undefined);
  assert.deepStrictEqual(store.threads(), []);

  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("saveCheckpoints event handler saves checkpoint", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "checkpoint-test-"));
  const dbPath = path.join(tmpDir, "checkpoints.db");
  const store = new CheckpointStore(dbPath);

  const handler = saveCheckpoints(store, "thread-abc");
  handler({ kind: "workflow.checkpointed", checkpoint: { id: "cp-x", status: "running" } });

  assert.deepStrictEqual(store.latest("thread-abc"), { id: "cp-x", status: "running" });

  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
