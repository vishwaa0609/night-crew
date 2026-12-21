import fs from 'node:fs';
import path from 'node:path';
import {
  SubagentSupervisor,
  FileSubagentSessionStore,
  LocalSandbox,
  createShellSubagentProfile,
} from '@future-agi/omega-core';
import { Batch, describeBatch } from './batches.js';

export function tirionEnv(config: { OPENROUTER_API_KEY?: string; GEMINI_API_KEY?: string; SONAR_TOKEN?: string }, env = process.env): Record<string, string> {
  const result: Record<string, string> = {};
  if (env.PATH) result.PATH = env.PATH;
  if (env.HOME) result.HOME = env.HOME;
  if (env.TIRION_HOME) result.TIRION_HOME = env.TIRION_HOME;
  if (config.OPENROUTER_API_KEY) result.OPENROUTER_API_KEY = config.OPENROUTER_API_KEY;
  if (config.GEMINI_API_KEY) result.GOOGLE_API_KEY = config.GEMINI_API_KEY;
  if (config.SONAR_TOKEN) result.SONAR_TOKEN = config.SONAR_TOKEN;
  return result;
}
export interface TirionProfileOptions {
  bin?: string;
  timeoutS?: number;
  model?: string;
  providerProfile?: string;
  maxModelRequests?: number;
  env: Record<string, string>;
}

export function tirionProfile({
  bin = 'tirion',
  timeoutS = 900,
  model = 'gemini-3.5-flash-lite',
  providerProfile = 'google',
  maxModelRequests = 20,
  env,
}: TirionProfileOptions) {
  const timeoutMs = (timeoutS + 60) * 1000;
  const profile = createShellSubagentProfile({
    id: 'tirion-fixer',
    name: 'Tirion (Sonar coding agent)',
    command: bin,
    args: [
      '--prompt',
      'Fix the SonarQube issues described in the task on standard input. Change only the flagged file, plus test files. Every line you change must be run by a test: if no existing test runs it, add a small test next to the existing tests that does. Run the tests before you finish. Leave your changes uncommitted: do not run git commit.',
      '--format',
      'result-json',
      '--mode',
      'build',
      '--access',
      'workspace',
      '--prompt-permission-mode',
      'auto-approve-ask',
      '--timeout',
      String(timeoutS),
      '--build-provider-profile',
      providerProfile,
      '--build-base-model',
      model,
      '--max-model-requests',
      String(maxModelRequests),
    ],
    env,
    timeoutMs,
  });
  return profile;
}

export interface TirionOutcome {
  status: 'succeeded' | 'failed' | 'timed_out' | 'cancelled';
  sessionId?: string;
  finalText: string;
  costUsd?: number;
  subagentSessionId: string;
}

export interface TirionResultJson {
  schema_version?: number;
  session_id?: string;
  sessionId?: string;
  outcome?: {
    status?: string;
  };
  exit_code?: number;
  exit_classification?: string;
  final_text?: string;
  finalText?: string;
  text?: string;
  tools?: {
    calls?: number;
    successes?: number;
    errors?: number;
    denials?: number;
  };
  usage?: {
    session?: {
      input_tokens?: number;
      output_tokens?: number;
      estimated_usd_micros?: number;
    };
  };
  status?: string;
  outcomeStatus?: 'succeeded' | 'failed' | 'timed_out' | 'cancelled';
  costUsd?: number;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null;
}

export function parseTirionResult(stdout: string): {
  sessionId?: string;
  finalText: string;
  outcomeStatus: 'succeeded' | 'failed' | 'timed_out' | 'cancelled';
  costUsd?: number;
  toolCalls?: number;
} {
  const lines = stdout.split('\n');
  let lastJson: TirionResultJson | null = null;
  let finalText = stdout;

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (line.startsWith('{') && line.endsWith('}')) {
      try {
        const parsed: unknown = JSON.parse(line);
        if (isRecord(parsed)) {
          const hasFields =
            typeof parsed.session_id === 'string' ||
            typeof parsed.sessionId === 'string' ||
            typeof parsed.final_text === 'string' ||
            typeof parsed.finalText === 'string' ||
            typeof parsed.text === 'string' ||
            typeof parsed.status === 'string' ||
            typeof parsed.outcomeStatus === 'string' ||
            isRecord(parsed.outcome) ||
            typeof parsed.exit_code === 'number' ||
            typeof parsed.exit_classification === 'string';
          if (hasFields) {
            lastJson = parsed as TirionResultJson;
            break;
          }
        }
      } catch {
        // ignore
      }
    }
  }

  if (lastJson) {
    const sessionId = lastJson.session_id ?? lastJson.sessionId;
    const final_text = lastJson.final_text ?? lastJson.finalText ?? lastJson.text;
    const exitCode = typeof lastJson.exit_code === 'number' ? lastJson.exit_code : undefined;
    const exitClassification = typeof lastJson.exit_classification === 'string' ? lastJson.exit_classification : undefined;
    const outcomeObj = isRecord(lastJson.outcome) ? lastJson.outcome : undefined;
    const outcomeStatusRaw = outcomeObj && typeof outcomeObj.status === 'string' ? outcomeObj.status : undefined;
    const statusRaw = lastJson.status ?? lastJson.outcomeStatus;

    let outcomeStatus: 'succeeded' | 'failed' | 'timed_out' | 'cancelled' = 'failed';
    if (exitCode === 143) {
      outcomeStatus = 'timed_out';
    } else if (exitCode === 130) {
      outcomeStatus = 'cancelled';
    } else if (exitClassification === 'success' && outcomeStatusRaw === 'completed') {
      outcomeStatus = 'succeeded';
    } else if (statusRaw) {
      if (['failed', 'timed_out', 'cancelled'].includes(statusRaw)) {
        outcomeStatus = statusRaw as any;
      } else if (statusRaw === 'success' || statusRaw === 'ok' || statusRaw === 'succeeded') {
        outcomeStatus = 'succeeded';
      }
    } else if (exitCode === 0) {
      outcomeStatus = 'succeeded';
    }

    finalText = final_text ?? stdout;
    const costUsd =
      isRecord(lastJson.usage) &&
      isRecord(lastJson.usage.session) &&
      typeof lastJson.usage.session.estimated_usd_micros === 'number'
        ? lastJson.usage.session.estimated_usd_micros / 1e6
        : typeof lastJson.costUsd === 'number'
        ? lastJson.costUsd
        : undefined;

    const toolCalls =
      isRecord(lastJson.tools) && typeof lastJson.tools.calls === 'number'
        ? lastJson.tools.calls
        : undefined;

    return {
      sessionId,
      finalText,
      outcomeStatus,
      costUsd,
      toolCalls,
    };
  }

  const trimmed = stdout.trim();
  const fallbackFinalText = trimmed.length > 500 ? trimmed.slice(-500) : trimmed;

  return {
    finalText: fallbackFinalText,
    outcomeStatus: 'failed',
  };
}

export interface TirionOutcome {
  status: 'succeeded' | 'failed' | 'timed_out' | 'cancelled';
  sessionId?: string;
  finalText: string;
  costUsd?: number;
  subagentSessionId: string;
  toolCalls?: number;
}

export class TirionFixer {
  private supervisor: SubagentSupervisor;
  private profile: ReturnType<typeof tirionProfile>;

  constructor({
    storePath,
    supervisorId = 'night-crew',
    profile,
  }: {
    storePath: string;
    supervisorId?: string;
    profile: ReturnType<typeof tirionProfile>;
  }) {
    const store = new FileSubagentSessionStore(storePath);
    this.supervisor = new SubagentSupervisor({
      supervisorId,
      store,
    });
    this.profile = profile;
  }

  async fix(batch: Batch, worktreeDir: string, task?: string): Promise<TirionOutcome> {
    let source: string | undefined;
    try {
      source = fs.readFileSync(path.join(worktreeDir, batch.file), 'utf-8');
    } catch {
      source = undefined;
    }
    const taskText = task ?? describeBatch(batch, source);
    const sandbox = new LocalSandbox({
      mode: 'local',
      root: worktreeDir,
      inheritEnv: false,
    });

    const sessionRecord = await this.supervisor.start({
      profile: this.profile,
      task: taskText,
      sandbox,
      cwd: worktreeDir,
      metadata: {
        batchKey: batch.key,
      },
    });

    const completedRecord = await this.supervisor.wait(sessionRecord.id);
    const stdout = completedRecord.result?.stdout ?? '';
    const parsed = parseTirionResult(stdout);

    const status = completedRecord.status !== 'succeeded' ? (completedRecord.status as 'succeeded' | 'failed' | 'timed_out' | 'cancelled') : parsed.outcomeStatus;

    return {
      status,
      sessionId: parsed.sessionId,
      finalText: parsed.finalText,
      costUsd: parsed.costUsd,
      subagentSessionId: completedRecord.id,
      toolCalls: parsed.toolCalls,
    };
  }

  async dispose(): Promise<void> {
    await this.supervisor.dispose();
  }

  async sweepStaleSessions(): Promise<number> {
    const sessions = await this.supervisor.sweepStaleSessions();
    return sessions.length;
  }
}
