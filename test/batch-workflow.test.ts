import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createOmega, modelRouter, setDefaultToolJournal, InMemoryOmegaDurableTaskJournalStore, requireToolJournal } from "@future-agi/omega-core";
import { scriptedModel } from "@future-agi/omega-core/testing";
import { createCrewAgents } from "../src/crew/agents.js";
import { createBatchWorkflow, runBatch } from "../src/crew/batch-workflow.js";
import { CheckpointStore } from "../src/crew/checkpoints.js";

test("batch workflow execution with scripted model (approve path)", async () => {
  const model = scriptedModel({
    turns: [
      "APPROVE\n# Summary\nFixed issue.\n## Fixed issues\n- S123, lines 1-2\n## How it was verified\nRan tests.",
    ],
  });

  try {
    requireToolJournal();
    setDefaultToolJournal(new InMemoryOmegaDurableTaskJournalStore());
  } catch {}

  const router = modelRouter({
    id: "test-router",
    providers: [model],
    fallbackOnError: true,
  });

  const agents = createCrewAgents("test-router");

  const logs: any[] = [];
  const deps = {
    prepare: async (batch: any) => ({ worktreeDir: "/tmp/wt", branch: "fix-branch" }),
    fix: async (batch: any, wt: string) => ({ success: true }),
    check: async (batch: any, wt: string) => ({ ok: true, diff: "diff content" }),
    publish: async (batch: any, wt: string, branch: string, prBody: string) => ({ number: 42, url: "https://github.com/pr/42" }),
    log: (agent: string, event: string, detail: any) => {
      logs.push({ agent, event, detail });
    },
  };

  const wf = createBatchWorkflow(deps, agents.reviewer);
  const app = createOmega({
    providers: [router],
    tools: wf.tools,
  });

  const batch = { key: "batch-1", rule: "S123", file: "src/foo.ts" };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wf-test-"));
  const store = new CheckpointStore(path.join(tmpDir, "cp.db"));

  const run = await runBatch({
    app,
    workflow: wf,
    batch,
    store,
    log: (ev) => {
      // event log
    },
  });

  assert.strictEqual(run.status, "succeeded");
  assert.strictEqual(store.threads().length, 0); // cleaned up on finish

  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("batch workflow execution with reject path", async () => {
  const model = scriptedModel({
    turns: [
      "REJECT: Changes behavior.\n# Summary\nBad fix.",
    ],
  });

  try {
    requireToolJournal();
    setDefaultToolJournal(new InMemoryOmegaDurableTaskJournalStore());
  } catch {}

  const router = modelRouter({
    id: "test-router",
    providers: [model],
    fallbackOnError: true,
  });

  const agents = createCrewAgents("test-router");

  const deps = {
    prepare: async (batch: any) => ({ worktreeDir: "/tmp/wt", branch: "fix-branch" }),
    fix: async (batch: any, wt: string) => ({ success: true }),
    check: async (batch: any, wt: string) => ({ ok: true, diff: "diff content" }),
    publish: async (batch: any, wt: string, branch: string, prBody: string) => ({ number: 42, url: "https://github.com/pr/42" }),
    log: (agent: string, event: string, detail: any) => {},
  };

  const wf = createBatchWorkflow(deps, agents.reviewer);
  const app = createOmega({
    providers: [router],
    tools: wf.tools,
  });

  const batch = { key: "batch-2", rule: "S123", file: "src/foo.ts" };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wf-test-"));
  const store = new CheckpointStore(path.join(tmpDir, "cp.db"));

  const run = await runBatch({
    app,
    workflow: wf,
    batch,
    store,
    log: (ev) => {},
  });

  assert.strictEqual(run.status, "succeeded");
  const output = run.output || run.result;
  const parsed = typeof output === "string" ? JSON.parse(output) : output;
  assert.strictEqual(parsed.published, false);
  assert.ok(parsed.reason.includes("Review rejected"));

  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
