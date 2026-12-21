export interface NightCrewConfig {
  SONAR_TOKEN: string;
  SONAR_ORG: string;
  SONAR_PROJECT_KEY: string;
  TARGET_REPO: string;
  TARGET_DIR: string;
  GITHUB_TOKEN: string;
  OPENROUTER_API_KEY: string;
  GEMINI_API_KEY: string;
  SONAR_HOST: string;
  NIGHT_CREW_MODELS: string;
  TIRION_BIN: string;
  TIRION_TIMEOUT_S: number;
  TIRION_MAX_MODEL_REQUESTS: number;
  BATCH_GAP_S: number;
  REVIEW_GAP_S?: number;
  /** Seconds to wait after a per-minute limit or a 503 before running Tirion again. */
  RATE_LIMIT_WAIT_S?: number;
  TEST_COMMAND: string;
  /** Optional compile check run after the tests, for example "npx tsc --noEmit -p .". */
  TYPECHECK_COMMAND?: string;
  TEST_COVERAGE?: string;
  STATE_DIR: string;
}

export function loadConfig(env = process.env): NightCrewConfig {
  const missing: string[] = [];

  const SONAR_TOKEN = env.SONAR_TOKEN;
  if (!SONAR_TOKEN) missing.push('SONAR_TOKEN');

  const SONAR_ORG = env.SONAR_ORG;
  if (!SONAR_ORG) missing.push('SONAR_ORG');

  const SONAR_PROJECT_KEY = env.SONAR_PROJECT_KEY;
  if (!SONAR_PROJECT_KEY) missing.push('SONAR_PROJECT_KEY');

  const TARGET_REPO = env.TARGET_REPO;
  if (!TARGET_REPO) missing.push('TARGET_REPO');

  const TARGET_DIR = env.TARGET_DIR;
  if (!TARGET_DIR) missing.push('TARGET_DIR');

  const GITHUB_TOKEN = env.GITHUB_TOKEN;
  if (!GITHUB_TOKEN) missing.push('GITHUB_TOKEN');

  const NIGHT_CREW_MODELS = env.NIGHT_CREW_MODELS || 'google:gemini-3.5-flash-lite';
  const OPENROUTER_API_KEY = env.OPENROUTER_API_KEY || '';
  const GEMINI_API_KEY = env.GEMINI_API_KEY || env.GOOGLE_API_KEY || '';
  // Only the key of the configured model's provider is required.
  if (NIGHT_CREW_MODELS.trim().startsWith('openrouter:')) {
    if (!OPENROUTER_API_KEY) missing.push('OPENROUTER_API_KEY');
  } else if (!GEMINI_API_KEY) {
    missing.push('GEMINI_API_KEY');
  }

  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }

  const SONAR_HOST = env.SONAR_HOST || 'https://sonarcloud.io';
  const TIRION_BIN = env.TIRION_BIN || 'tirion';
  const TIRION_TIMEOUT_S = env.TIRION_TIMEOUT_S !== undefined ? Number(env.TIRION_TIMEOUT_S) : 900;
  const TIRION_MAX_MODEL_REQUESTS = env.TIRION_MAX_MODEL_REQUESTS !== undefined ? Number(env.TIRION_MAX_MODEL_REQUESTS) : 20;
  const BATCH_GAP_S = env.BATCH_GAP_S !== undefined ? Number(env.BATCH_GAP_S) : 420;
  // Pause between Tirion's fix and the reviewer so one batch stays under the free tier's tokens-per-minute limit.
  const REVIEW_GAP_S = env.REVIEW_GAP_S !== undefined ? Number(env.REVIEW_GAP_S) : 65;
  const RATE_LIMIT_WAIT_S = env.RATE_LIMIT_WAIT_S !== undefined ? Number(env.RATE_LIMIT_WAIT_S) : 65;
  const TEST_COMMAND = env.TEST_COMMAND || 'npm test';
  const TEST_COVERAGE = env.TEST_COVERAGE || '';
  const STATE_DIR = env.STATE_DIR || 'state';

  const config: NightCrewConfig = {
    SONAR_TOKEN: SONAR_TOKEN!,
    SONAR_ORG: SONAR_ORG!,
    SONAR_PROJECT_KEY: SONAR_PROJECT_KEY!,
    TARGET_REPO: TARGET_REPO!,
    TARGET_DIR: TARGET_DIR!,
    GITHUB_TOKEN: GITHUB_TOKEN!,
    OPENROUTER_API_KEY,
    GEMINI_API_KEY,
    SONAR_HOST,
    NIGHT_CREW_MODELS,
    TIRION_BIN,
    TIRION_TIMEOUT_S,
    TIRION_MAX_MODEL_REQUESTS,
    BATCH_GAP_S,
    REVIEW_GAP_S,
    RATE_LIMIT_WAIT_S,
    TEST_COMMAND,
    TYPECHECK_COMMAND: env.TYPECHECK_COMMAND || '',
    TEST_COVERAGE,
    STATE_DIR,
  };

  return Object.freeze(config);
}

export function redactConfig(config: NightCrewConfig): Record<string, unknown> {
  return {
    ...config,
    SONAR_TOKEN: '***',
    GITHUB_TOKEN: '***',
    OPENROUTER_API_KEY: '***',
    GEMINI_API_KEY: '***',
  };
}
