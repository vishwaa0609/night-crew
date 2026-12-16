import path from 'node:path';
import fs from 'node:fs';
import { NightCrewConfig } from './config.js';
import { SonarClient } from './sonar/client.js';
import { GitHubClient } from './github/client.js';
import { Git, execFileExec } from './git.js';
import { Ledger } from './state/ledger.js';
import { RunLog } from './state/runlog.js';
import { CheckpointStore } from './crew/checkpoints.js';
import { TirionFixer, tirionProfile } from './crew/tirion.js';
import { createCrewAgents } from './crew/agents.js';
import { createCrewRouter, parseModelList } from './crew/models.js';
import { createBatchWorkflow } from './crew/batch-workflow.js';
import { createOmega } from '@future-agi/omega-core';

export interface NightCrewContext {
  config: NightCrewConfig;
  sonar: SonarClient;
  github: GitHubClient;
  git: Git;
  ledger: Ledger;
  runlog: RunLog;
  checkpoints: CheckpointStore;
  fixer: TirionFixer;
  app: any;
  workflow: any;
  scoutAgent: any;
  exec: typeof execFileExec;
  now: () => Date;
}

export async function createContext(config: NightCrewConfig, now: () => Date = () => new Date()): Promise<NightCrewContext> {
  const sonar = new SonarClient({
    host: config.SONAR_HOST,
    token: config.SONAR_TOKEN,
  });

  const github = new GitHubClient({
    token: config.GITHUB_TOKEN,
    repo: config.TARGET_REPO,
  });

  const git = new Git(execFileExec, config.TARGET_DIR);

  const stateDir = config.STATE_DIR;
  const ledger = new Ledger(path.join(stateDir, 'ledger.json'), now);
  const runlog = new RunLog(path.join(stateDir, 'runlog.jsonl'), now);
  const checkpoints = new CheckpointStore(path.join(stateDir, 'checkpoints.sqlite'));

  const modelList = parseModelList(config.NIGHT_CREW_MODEL);
  const router = createCrewRouter(modelList);
  const agents = createCrewAgents(modelList[0]);

  const profile = tirionProfile({
    bin: config.TIRION_BIN,
    timeoutS: config.TIRION_TIMEOUT_S,
    model: modelList[0],
    env: {
      ...process.env,
      GEMINI_API_KEY: config.GEMINI_API_KEY,
    },
  });

  const fixer = new TirionFixer({
    storePath: path.join(stateDir, 'sessions'),
    supervisorId: 'night-crew',
    profile,
  });

  // deps and workflow will be built by createBatchDeps in night.ts or wrapped here
  const scoutAgent = agents.scout;

  // placeholder app / workflow before batch deps are fully bound
  const routerApp = createOmega({
    providers: [router],
  });

  return {
    config,
    sonar,
    github,
    git,
    ledger,
    runlog,
    checkpoints,
    fixer,
    app: routerApp,
    workflow: null,
    scoutAgent,
    exec: execFileExec,
    now,
  };
}
