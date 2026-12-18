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
