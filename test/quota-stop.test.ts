import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeQuotaStop, quotaStoppedToday } from "../src/crew/night.js";

test("quota stop marker holds for the rest of the UTC day only", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quota-"));
  const day = new Date("2026-12-18T20:00:00Z");
  assert.strictEqual(quotaStoppedToday(dir, day), false);
  writeQuotaStop(dir, day);
  assert.strictEqual(quotaStoppedToday(dir, new Date("2026-12-18T23:59:00Z")), true);
  assert.strictEqual(quotaStoppedToday(dir, new Date("2026-12-19T00:00:00Z")), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("quota day follows the provider's reset time zone", async () => {
  const { quotaDay } = await import("../src/crew/night.js");
  const { quotaDayTimeZone, tirionProviderProfile } = await import("../src/crew/models.js");
  // 2026-12-19 07:00 UTC is still Dec 18 in Pacific time, when Gemini's quota day ends.
  const at = new Date("2026-12-19T07:00:00Z");
  assert.strictEqual(quotaDay(at, quotaDayTimeZone("google:gemini-3.5-flash-lite")), "2026-12-18");
  assert.strictEqual(quotaDay(at, quotaDayTimeZone("openrouter:x/y:free")), "2026-12-19");
  assert.strictEqual(tirionProviderProfile("openrouter:x/y:free"), "openrouter");
  assert.strictEqual(tirionProviderProfile("google:gemini-3.5-flash-lite"), "google");
});

test("tirionError pulls the provider error out of Tirion's result JSON", async () => {
  const { tirionError } = await import("../src/crew/night.js");
  const json = JSON.stringify({ outcome: { status: "failed" }, error: "Google rejected request (RESOURCE_EXHAUSTED): quotaId GenerateRequestsPerDay" });
  assert.ok(tirionError(json)?.includes("GenerateRequestsPerDay"));
  assert.strictEqual(tirionError("plain text"), undefined);
  assert.strictEqual(tirionError(undefined), undefined);
  assert.ok(tirionError('{"error":"cut off here')?.includes("cut off"));
});

test("isPerMinuteLimit tells a per-minute limit from a daily one", async () => {
  const { isPerMinuteLimit } = await import("../src/crew/night.js");
  assert.strictEqual(isPerMinuteLimit("RESOURCE_EXHAUSTED quotaId: GenerateContentInputTokensPerModelPerMinute-FreeTier"), true);
  assert.strictEqual(isPerMinuteLimit("RESOURCE_EXHAUSTED quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier"), false);
  assert.strictEqual(isPerMinuteLimit("Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 250000, model: gemini-3.5-flash-lite, description: Generate content input tokens per minute limit exceeded on Free Tier."), true);
  assert.strictEqual(isPerMinuteLimit("Generate content requests per day limit exceeded on Free Tier"), false);
  assert.strictEqual(isPerMinuteLimit("RESOURCE_EXHAUSTED"), false);
  assert.strictEqual(isPerMinuteLimit(undefined), false);
});

test("a Tirion result whose numbers contain 429 is not a quota error", async () => {
  const { fixErrorText } = await import("../src/crew/night.js");
  const { isQuotaError } = await import("../src/crew/models.js");
  const stepLimit = JSON.stringify({ schema_version: 1, outcome: { status: "incomplete", reason: "step_limit" }, usage: { input_tokens: 142987 } });
  assert.strictEqual(isQuotaError(fixErrorText(stepLimit)), false);
  const limited = JSON.stringify({ schema_version: 1, error: "Google rejected request (RESOURCE_EXHAUSTED): tokens per minute" });
  assert.strictEqual(isQuotaError(fixErrorText(limited)), true);
  assert.strictEqual(isQuotaError(fixErrorText("Rate limit exceeded (429)")), true);
  assert.strictEqual(fixErrorText(undefined), "");
  assert.strictEqual(isQuotaError("costUsd 0.1429"), false);
});
