import test from "node:test";
import assert from "node:assert";
import { DEFAULT_MODELS, parseModelList, createCrewRouter, tirionModelName, isQuotaError } from "../src/crew/models.js";

test("DEFAULT_MODELS has expected models", () => {
  assert.deepStrictEqual(DEFAULT_MODELS, ["openrouter:nvidia/nemotron-3-ultra-550b-a55b:free"]);
});

test("parseModelList parses comma-separated values", () => {
  assert.deepStrictEqual(parseModelList("model1, model2 ,model3"), ["model1", "model2", "model3"]);
  assert.deepStrictEqual(parseModelList(""), DEFAULT_MODELS);
  assert.deepStrictEqual(parseModelList(undefined), DEFAULT_MODELS);
});

test("tirionModelName strips provider prefixes", () => {
  assert.strictEqual(tirionModelName("openrouter:nvidia/nemotron-3-ultra-550b-a55b:free"), "nvidia/nemotron-3-ultra-550b-a55b:free");
  assert.strictEqual(tirionModelName("google:gemini-3.5-flash-lite"), "gemini-3.5-flash-lite");
  assert.strictEqual(tirionModelName("openai:gpt-4"), "openai:gpt-4");
});

test("isQuotaError identifies quota and rate limit errors", () => {
  assert.strictEqual(isQuotaError("Error: RESOURCE_EXHAUSTED"), true);
  assert.strictEqual(isQuotaError("Quota exceeded"), true);
  assert.strictEqual(isQuotaError("HTTP error 429 too many requests"), true);
  assert.strictEqual(isQuotaError("Rate limit exceeded: free-models-per-day"), true);
  assert.strictEqual(isQuotaError("All systems operational"), false);
});
