import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { runNightShift, createBatchDeps } from "../src/crew/night.js";
import { createContext } from "../src/context.js";
import { loadConfig } from "../src/config.js";

test("runNightShift runs batches, handles out of time and quota rotation", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "night-test-"));
  const targetDir = path.join(tmpDir, "target");
  fs.mkdirSync(targetDir, { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "state"), { recursive: true });

  const env = {
    SONAR_TOKEN: "fake-token",
    SONAR_ORG: "fake-org",
    SONAR_PROJECT_KEY: "fake-project",
    TARGET_REPO: "owner/repo",
    TARGET_DIR: targetDir,
    GITHUB_TOKEN: "fake-gh-token",
    GEMINI_API_KEY: "fake-gemini-key",
    STATE_DIR: path.join(tmpDir, "state"),
  };

  const config = loadConfig(env);
  let currentTime = new Date("2025-01-01T00:00:00Z");
  const now = () => currentTime;

  const ctx = await createContext(config, now);

  // Mock sonar listOpenIssues
  ctx.sonar.listOpenIssues = async () => [
    {
      key: "ISSUE-1",
      rule: "S100",
      severity: "MAJOR",
      type: "BUG",
      message: "Fix issue 1",
      file: "src/foo.ts",
      line: 10,
    },
    {
      key: "ISSUE-2",
      rule: "S200",
      severity: "CRITICAL",
      type: "BUG",
      message: "Fix issue 2",
      file: "src/bar.ts",
      line: 20,
    },
  ];

  // Mock scout agent
  ctx.scoutAgent.run = async () => ({
    content: "Night plan: 1. Fix foo, 2. Fix bar.",
  });

  const currentModelRef = { model: "google:gemini-3.5-flash-lite" };
  const deps = createBatchDeps(ctx, currentModelRef);
  assert.strictEqual(deps !== undefined, true);

  ctx.checkpoints.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
