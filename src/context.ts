import path from 'node:path';
import fs from 'node:fs';
import { NightCrewConfig } from './config.js';
import { SonarClient } from './sonar/client.js';
import { GitHubClient } from './github/client.js';
import { Git, execFileExec } from './git.js';
import { Ledger } from './state/ledger.js';
import { RunLog } from './state/runlog.js';
import { CheckpointStore } from './crew/checkpoints.js';
import { TirionFixer, tirionProfile, tirionEnv } from './crew/tirion.js';
import { createCrewAgents } from './crew/agents.js';
import { createCrewRouter, parseModelList, tirionModelName, tirionProviderProfile } from './crew/models.js';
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
  app: ReturnType<typeof createOmega>;
  workflow: ReturnType<typeof createBatchWorkflow> | null;
  scoutAgent: ReturnType<typeof createCrewAgents>['scout'];
  router: ReturnType<typeof createCrewRouter>;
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

  const modelList = parseModelList(config.NIGHT_CREW_MODELS);
  const router = createCrewRouter(modelList);
  const agents = createCrewAgents(router.id);

  const profile = tirionProfile({
    bin: config.TIRION_BIN,
    timeoutS: config.TIRION_TIMEOUT_S,
    maxModelRequests: config.TIRION_MAX_MODEL_REQUESTS,
    model: tirionModelName(modelList[0]),
    providerProfile: tirionProviderProfile(modelList[0]),
    env: tirionEnv(config),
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
    router,
    exec: execFileExec,
    now,
  };
}
