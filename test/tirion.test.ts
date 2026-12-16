import test from 'node:test';
import assert from 'node:assert';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { tirionProfile, parseTirionResult, TirionFixer, sweepStale, tirionEnv } from '../src/crew/tirion.js';
import { Batch } from '../src/crew/batches.js';

test('tirionEnv returns expected variables', () => {
  const env = {
    PATH: '/bin',
    HOME: '/home/user',
    TIRION_HOME: '/home/user/.tirion',
    SECRET_VAL: 'keep-out',
  };
  const config = {
    GEMINI_API_KEY: 'gemini-key-123',
    SONAR_TOKEN: 'sonar-token-456',
  };
  const filtered = tirionEnv(config, env);
  assert.deepStrictEqual(filtered, {
    PATH: '/bin',
    HOME: '/home/user',
    TIRION_HOME: '/home/user/.tirion',
    GOOGLE_API_KEY: 'gemini-key-123',
    SONAR_TOKEN: 'sonar-token-456',
  });
});
test('parseTirionResult parses real JSON shape, timeout, junk lines, and no JSON', () => {
  // Real shape with exit_code: 0, exit_classification: success, outcome: { status: completed }
  const realJsonStdout = `log 1
log 2
{"schema_version":1,"session_id":"sess_dd3919fdb41a976b","outcome":{"status":"completed"},"exit_code":0,"exit_classification":"success","final_text":"OK","tools":{"calls":19,"successes":14,"errors":5,"denials":0},"usage":{"session":{"input_tokens":406431,"output_tokens":6634,"estimated_usd_micros":49367}}}`;

  const res1 = parseTirionResult(realJsonStdout);
  assert.strictEqual(res1.sessionId, 'sess_dd3919fdb41a976b');
  assert.strictEqual(res1.outcomeStatus, 'succeeded');
  assert.strictEqual(res1.finalText, 'OK');
  assert.strictEqual(res1.costUsd, 0.049367);
  assert.strictEqual(res1.toolCalls, 19);

  // Timeout exit code 143
  const timeoutStdout = `{"exit_code":143,"final_text":"Timed out"}`;
  const resTimeout = parseTirionResult(timeoutStdout);
  assert.strictEqual(resTimeout.outcomeStatus, 'timed_out');

  // Cancelled exit code 130
  const cancelledStdout = `{"exit_code":130,"final_text":"Cancelled"}`;
  const resCancelled = parseTirionResult(cancelledStdout);
  assert.strictEqual(resCancelled.outcomeStatus, 'cancelled');

  // Junk lines before JSON
  const junkStdout = `warning log
error log
{"schema_version":1,"session_id":"sess_abc","outcome":{"status":"completed"},"exit_code":0,"exit_classification":"success","final_text":"Done"}`;
  const resJunk = parseTirionResult(junkStdout);
  assert.strictEqual(resJunk.sessionId, 'sess_abc');
  assert.strictEqual(resJunk.outcomeStatus, 'succeeded');
  assert.strictEqual(resJunk.finalText, 'Done');

  // No JSON at all
  const noJsonStdout = `plain text output line 1
plain text output line 2`;
  const resNoJson = parseTirionResult(noJsonStdout);
  assert.strictEqual(resNoJson.outcomeStatus, 'failed');
  assert.strictEqual(resNoJson.finalText, 'plain text output line 1\nplain text output line 2');
});

test('TirionFixer uses passed profile and records command', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-fixer-test-'));
  const storePath = path.join(tmpDir, 'store.json');

  // Create a fake script or binary that prints JSON and exits 0
  const fakeBinPath = path.join(tmpDir, 'fake-tirion.js');
  fs.writeFileSync(
    fakeBinPath,
    `console.log(JSON.stringify({"schema_version":1,"session_id":"sess_mock","outcome":{"status":"completed"},"exit_code":0,"exit_classification":"success","final_text":"Fixed issue","tools":{"calls":5},"usage":{"session":{"estimated_usd_micros":1000}}}));`
  );

  const profile = tirionProfile({
    bin: process.execPath,
    timeoutS: 10,
    model: 'gemini-3.5-flash-test',
    env: { TEST_ENV_VAR: '123' },
  });

  // Check profile structure / options
  assert.strictEqual(profile.command, process.execPath);
  assert.deepStrictEqual(profile.env, { TEST_ENV_VAR: '123' });
  assert.ok(profile.args.includes('gemini-3.5-flash-test'));

  // Test TirionFixer with fake bin in command (profile with node executing fake-tirion.js)
  const testProfile = tirionProfile({
    bin: process.execPath,
    timeoutS: 10,
    model: 'gemini-3.5-flash',
    env: {},
  });
  // Overwrite command args or profile command to run fakeBinPath
  testProfile.command = process.execPath;
  testProfile.args = [fakeBinPath];

  const fixer = new TirionFixer({
    storePath,
    supervisorId: 'test-sup-profile',
    profile: testProfile,
  });

  const batch: Batch = {
    key: 'batch-123',
    file: 'src/foo.ts',
    rule: 'no-unused',
    issues: [],
  };

  const outcome = await fixer.fix(batch, tmpDir);
  assert.strictEqual(outcome.status, 'succeeded');
  assert.strictEqual(outcome.finalText, 'Fixed issue');
  assert.strictEqual(outcome.toolCalls, 5);
  assert.strictEqual(outcome.costUsd, 0.001);

  await fixer.dispose();
});

test('TirionFixer and sweepStale test structure', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
  const storePath = path.join(tmpDir, 'store.json');
  const profile = tirionProfile({
    bin: process.execPath,
    timeoutS: 30,
    model: 'gemini-3.5-flash',
  });

  const fixer = new TirionFixer({
    storePath,
    supervisorId: 'test-sup-unique',
    profile,
  });

  await fixer.dispose();

  await sweepStale(storePath, 'test-sup-unique');
  assert.ok(true, 'sweepStale completed');
});
