import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RunLog, formatTimeline } from '../src/state/runlog.ts';

test('RunLog append and read', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-crew-runlog-'));
  const logPath = path.join(tmpDir, 'state', 'runlog.jsonl');

  let fixedTime = new Date('2025-01-01T12:34:56Z');
  const nowFn = () => fixedTime;

  const log = new RunLog(logPath, nowFn);

  // Read empty/missing file
  assert.deepEqual(log.read(), []);

  log.append('agent-1', 'start', 'Beginning task');
  log.append('agent-2', 'finish', 'Done task');

  const entries = log.read();
  assert.equal(entries.length, 2);
  assert.equal(entries[0].agent, 'agent-1');
  assert.equal(entries[0].event, 'start');
  assert.equal(entries[0].detail, 'Beginning task');
  assert.equal(entries[1].agent, 'agent-2');
  assert.equal(entries[1].event, 'finish');
});

test('formatTimeline formats correctly with padding and UTC times', () => {
  const entries = [
    {
      ts: '2025-01-01T08:01:02Z',
      agent: 'planner',
      event: 'plan',
      detail: 'Planned 3 steps',
    },
    {
      ts: '2025-01-01T08:15:30Z',
      agent: 'coder-subagent',
      event: 'edit_file',
      detail: 'Edited src/http.ts',
    },
  ];

  const lines = formatTimeline(entries);
  assert.equal(lines.length, 2);
  // agent lengths: 'planner' (7), 'coder-subagent' (14). max agent len = 14.
  // event lengths: 'plan' (4), 'edit_file' (9). max event len = 9.

  assert.equal(
    lines[0],
    '08:01:02  planner         plan       Planned 3 steps'
  );
  assert.equal(
    lines[1],
    '08:15:30  coder-subagent  edit_file  Edited src/http.ts'
  );

  assert.deepEqual(formatTimeline([]), []);
});
