import { defineWorkflow, inputStep, toolStep, agentStep, outputStep, tool } from "@future-agi/omega-core";
import { parseReviewVerdict } from "./agents.js";

export interface BatchWorkflowDeps {
  prepare(batch: any): Promise<{ worktreeDir: string; branch: string }>;
  fix(batch: any, worktreeDir: string): Promise<any>;
  check(batch: any, worktreeDir: string): Promise<any>;
  publish(batch: any, worktreeDir: string, branch: string, prBody: string): Promise<{ number: number; url: string }>;
  log(agent: string, event: string, detail: any): void;
}

export function createBatchWorkflow(deps: BatchWorkflowDeps, reviewerAgent: any) {
  const prepareTool = tool({
    name: "prepare_worktree",
    description: "Prepare worktree for batch",
    inputSchema: { batchJson: "string" },
    execute: async (args: { batchJson: string }) => {
      const batch = JSON.parse(args.batchJson);
      deps.log("fixer", "prepare", { batchKey: batch.key });
      try {
        const res = await deps.prepare(batch);
        return res;
      } catch (err: any) {
        deps.log("fixer", "prepare_error", err.message);
        throw err;
      }
    },
  });

  const fixTool = tool({
    name: "tirion_fix",
    description: "Fix batch issues using Tirion",
    inputSchema: { batchJson: "string", worktreeDir: "string" },
    execute: async (args: { batchJson: string; worktreeDir: string }) => {
      const batch = JSON.parse(args.batchJson);
      deps.log("fixer", "fix", { batchKey: batch.key });
      try {
        const res = await deps.fix(batch, args.worktreeDir);
        return res;
      } catch (err: any) {
        deps.log("fixer", "fix_error", err.message);
        throw err;
      }
    },
  });

  const checkTool = tool({
    name: "run_checks",
    description: "Run automatic checks and get diff",
    inputSchema: { batchJson: "string", worktreeDir: "string" },
    execute: async (args: { batchJson: string; worktreeDir: string }) => {
      const batch = JSON.parse(args.batchJson);
      deps.log("verifier", "check", { batchKey: batch.key });
      try {
        const res = await deps.check(batch, args.worktreeDir);
        return res;
      } catch (err: any) {
        deps.log("verifier", "check_error", err.message);
        throw err;
      }
    },
  });

  const publishTool = tool({
    name: "open_pull_request",
    description: "Open pull request if review approves and checks ok",
    inputSchema: {
      batchJson: "string",
      worktreeDir: "string",
      branch: "string",
      reviewContent: "string",
      checkContent: "object",
    },
    execute: async (args: {
      batchJson: string;
      worktreeDir: string;
      branch: string;
      reviewContent: any;
      checkContent: any;
    }) => {
      const batch = JSON.parse(args.batchJson);
      const reviewText = typeof args.reviewContent === "string" 
        ? args.reviewContent 
        : (args.reviewContent?.content || JSON.stringify(args.reviewContent));
      const verdict = parseReviewVerdict(reviewText);
      let checkRes: any = args.checkContent;
      if (checkRes && typeof checkRes === "object" && "content" in checkRes) {
        checkRes = checkRes.content;
      }
      if (typeof checkRes === "string") {
        try {
          checkRes = JSON.parse(checkRes);
        } catch {
          checkRes = { ok: false, reasons: [checkRes] };
        }
      }
      const checksOk = checkRes.ok === true || checkRes.success === true;
      if (verdict.approved && checksOk) {
        deps.log("publisher", "publish", { batchKey: batch.key });
        try {
          const pub = await deps.publish(batch, args.worktreeDir, args.branch, verdict.prBody);
          return { published: true, number: pub.number, url: pub.url, reason: "" };
        } catch (err: any) {
          deps.log("publisher", "publish_error", err.message);
          throw err;
        }
      } else {
        const reason = !verdict.approved
          ? `Review rejected: ${verdict.reason || "unknown"}`
          : `Checks failed: ${JSON.stringify(checkRes.reasons || checkRes)}`;
        deps.log("publisher", "reject", { batchKey: batch.key, reason });
        return { published: false, number: 0, url: "", reason };
      }
    },
  });

  return defineWorkflow({
    name: "Night Crew batch",
    steps: [
      inputStep(),
      toolStep("prepare", prepareTool, {
        arguments: { batchJson: "{{input.batchJson}}" },
      }),
      toolStep("fix", fixTool, {
        arguments: {
          batchJson: "{{input.batchJson}}",
          worktreeDir: "{{nodes.prepare.content.worktreeDir}}",
        },
      }),
      toolStep("check", checkTool, {
        arguments: {
          batchJson: "{{input.batchJson}}",
          worktreeDir: "{{nodes.prepare.content.worktreeDir}}",
        },
      }),
      agentStep("review", reviewerAgent, {
        input:
          "SonarQube issues for batch: {{input.batchJson}}\nCheck results and diff: {{nodes.check.content}}\nTirion fix output: {{nodes.fix.content}}",
      }),
      toolStep("publish", publishTool, {
        arguments: {
          batchJson: "{{input.batchJson}}",
          worktreeDir: "{{nodes.prepare.content.worktreeDir}}",
          branch: "{{nodes.prepare.content.branch}}",
          reviewContent: "{{nodes.review.content}}",
          checkContent: "{{nodes.check.content}}",
        },
      }),
      outputStep("final", { inputFrom: "nodes.publish.content" }),
    ],
  });
}

export async function runBatch({
  app,
  workflow,
  batch,
  store,
  log,
}: {
  app: any;
  workflow: any;
  batch: any;
  store: any;
  log: any;
}) {
  const threadId = batch.key;
  const latestCheckpoint = store.latest(threadId);

  const onEvent = (event: any) => {
    log(event);
    if (event && event.kind === "workflow.checkpointed" && event.checkpoint) {
      store.put(threadId, event.checkpoint);
    }
  };

  const input = { batchJson: JSON.stringify(batch) };
  let run;

  if (latestCheckpoint && latestCheckpoint.status !== "finished" && latestCheckpoint.status !== "succeeded") {
    // Resume from the last checkpoint: steps that already finished (prepare, fix, ...) are not run again.
    log({ kind: "night_crew.resume", checkpointId: latestCheckpoint.id });
    run = await app.resumeWorkflow(workflow, input, { checkpoint: latestCheckpoint, onEvent });
  } else {
    run = await app.runWorkflow(workflow, input, { onEvent });
  }

  if (run.status === "succeeded" || run.status === "finished") {
    store.delete(threadId);
  }

  return run;
}
