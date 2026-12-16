import test from 'node:test';
import assert from 'node:assert';
import { parseCliArgs } from '../src/cli.js';

test('parseCliArgs parses correctly', () => {
  const args = ['run', '--until', '05:00', '--dry-run'];
  const parsed = parseCliArgs(args);
  
  assert.strictEqual(parsed.command, 'run');
  assert.strictEqual(parsed.until, '05:00');
  assert.strictEqual(parsed['dry-run'], true);
});
