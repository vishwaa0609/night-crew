import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, redactConfig } from '../src/config.ts';

test('loadConfig defaults and missing variables', () => {
  const originalEnv = process.env;
  process.env = { ...originalEnv };

  // Clear required
  delete process.env.SONAR_TOKEN;
  delete process.env.SONAR_ORG;
  delete process.env.SONAR_PROJECT_KEY;
  delete process.env.TARGET_REPO;
  delete process.env.TARGET_DIR;
  delete process.env.GITHUB_TOKEN;
  delete process.env.GEMINI_API_KEY;

  assert.throws(() => {
    loadConfig();
  }, (err: Error) => {
    assert.ok(err.message.includes('SONAR_TOKEN'));
    assert.ok(err.message.includes('GITHUB_TOKEN'));
    return true;
  });

  // Provide valid env
  process.env.SONAR_TOKEN = 'stoken';
  process.env.SONAR_ORG = 'sorg';
  process.env.SONAR_PROJECT_KEY = 'sproj';
  process.env.TARGET_REPO = 'trepo';
  process.env.TARGET_DIR = 'tdir';
  process.env.GITHUB_TOKEN = 'gtoken';
  process.env.GEMINI_API_KEY = 'gkey';

  const config = loadConfig();
  assert.equal(config.SONAR_HOST, 'https://sonarcloud.io');
  assert.equal(config.NIGHT_CREW_MODELS, 'google:gemini-3.5-flash-lite,google:gemini-3.1-flash-lite,google:gemma-4-31b-it');
  assert.equal(config.TIRION_BIN, 'tirion');
  assert.equal(config.TIRION_TIMEOUT_S, 900);
  assert.equal(config.TEST_COMMAND, 'npm test');
  assert.equal(config.STATE_DIR, 'state');
  assert.ok(Object.isFrozen(config));

  process.env = originalEnv;
});

test('redactConfig redacts secrets', () => {
  const config = loadConfig({
    SONAR_TOKEN: 's1',
    SONAR_ORG: 's2',
    SONAR_PROJECT_KEY: 's3',
    TARGET_REPO: 's4',
    TARGET_DIR: 's5',
    GITHUB_TOKEN: 's6',
    GEMINI_API_KEY: 's7',
  });

  const redacted: any = redactConfig(config);
  assert.equal(redacted.SONAR_TOKEN, '***');
  assert.equal(redacted.GITHUB_TOKEN, '***');
  assert.equal(redacted.GEMINI_API_KEY, '***');
  assert.equal(redacted.SONAR_ORG, 's2');
});
