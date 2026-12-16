import test from "node:test";
import assert from "node:assert";
import { createCrewAgents, parseReviewVerdict } from "../src/crew/agents.js";

test("createCrewAgents returns Scout, Verifier, Reporter agents", () => {
  const agents = createCrewAgents("night-crew-model");
  assert.ok(agents.scout);
  assert.ok(agents.reviewer);
  assert.ok(agents.reporter);
});

test("parseReviewVerdict parses APPROVE and prBody", () => {
  const text = `APPROVE
# Summary
Fixed bug.
## Fixed issues
- rule: S123, lines: 10-15
## How it was verified
Ran npm test.`;

  const res = parseReviewVerdict(text);
  assert.strictEqual(res.approved, true);
  assert.strictEqual(res.reason, undefined);
  assert.ok(res.prBody.includes("Fixed bug."));
  assert.ok(res.prBody.includes("Fixed issues"));
});

test("parseReviewVerdict parses REJECT and reason", () => {
  const text = `REJECT: Changes behavior and deletes tests.
# Summary
Bad diff.`;

  const res = parseReviewVerdict(text);
  assert.strictEqual(res.approved, false);
  assert.strictEqual(res.reason, "Changes behavior and deletes tests.");
  assert.ok(res.prBody.includes("Bad diff."));
});
