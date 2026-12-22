import { requestWithRetry, HttpApiError } from '../http.js';

export class SonarApiError extends HttpApiError {
  constructor(status: number, endpoint: string) {
    super(status, endpoint, `Sonar API error: status ${status} at ${endpoint}`);
    this.name = 'SonarApiError';
  }
}

export interface SonarIssue {
  key: string;
  rule: string;
  severity: string;
  type: string;
  message: string;
  file: string;
  line?: number;
  effort?: string;
}

export interface QualityGateCondition {
  metricKey?: string;
  status?: string;
  [key: string]: unknown;
}

export interface QualityGateResult {
  status: string;
  conditions: QualityGateCondition[];
}

interface SonarRawIssue {
  key: string;
  rule: string;
  severity: string;
  type: string;
  message: string;
  component?: string;
  line?: number;
  effort?: string;
}

interface SonarSearchResponse {
  total?: number;
  issues?: SonarRawIssue[];
  [key: string]: unknown;
}

interface SonarQualityGateResponse {
  projectStatus?: {
    status: string;
    conditions?: QualityGateCondition[];
  };
  status?: string;
  conditions?: QualityGateCondition[];
  [key: string]: unknown;
}

export class SonarClient {
  private host: string;
  private token: string;
  private fetchImpl: typeof fetch;
  private retryDelayMs: number;

  constructor({
    host,
    token,
    fetchImpl = fetch,
    retryDelayMs = 500,
  }: {
    host: string;
    token: string;
    fetchImpl?: typeof fetch;
    retryDelayMs?: number;
  }) {
    this.host = host.replace(/\/$/, '');
    this.token = token;
    this.fetchImpl = fetchImpl;
    this.retryDelayMs = retryDelayMs;
  }

  private async request(path: string, params: Record<string, string | number | undefined> = {}): Promise<unknown> {
    const url = new URL(path, this.host);
    for (const [key, val] of Object.entries(params)) {
      if (val !== undefined) {
        url.searchParams.set(key, String(val));
      }
    }

    const response = await requestWithRetry({
      fetchImpl: this.fetchImpl,
      url,
      init: {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/json',
        },
      },
      retryDelayMs: this.retryDelayMs,
    });

    if (!response.ok) {
      throw new SonarApiError(response.status, path);
    }

    return await response.json();
  }

  async listOpenIssues({
    projectKey,
    organization,
    pageSize = 100,
    maxPages = 10,
  }: {
    projectKey: string;
    organization: string;
    pageSize?: number;
    maxPages?: number;
  }): Promise<SonarIssue[]> {
    const issues: SonarIssue[] = [];
    let p = 1;
    let totalRead = 0;

    while (p <= maxPages) {
      const data = (await this.request('/api/issues/search', {
        componentKeys: projectKey,
        organization,
        resolved: 'false',
        ps: pageSize,
        p,
      })) as SonarSearchResponse;

      const rawIssues = data.issues || [];
      const total = data.total ?? rawIssues.length;

      for (const raw of rawIssues) {
        const component = raw.component || '';
        const colonIdx = component.indexOf(':');
        const file = colonIdx !== -1 ? component.slice(colonIdx + 1) : component;

        issues.push({
          key: raw.key,
          rule: raw.rule,
          severity: raw.severity,
          type: raw.type,
          message: raw.message,
          file,
          line: raw.line,
          effort: raw.effort,
        });
      }

      totalRead += rawIssues.length;
      if (totalRead >= total || rawIssues.length === 0) {
        break;
      }
      p++;
    }

    return issues;
  }

  /** The error of the latest failed SonarQube analysis of a pull request, if its last one failed. */
  async failedAnalysis(projectKey: string, pullRequest: string | number): Promise<string | undefined> {
    const data = (await this.request('/api/ce/activity', { component: projectKey, ps: 50 })) as {
      tasks?: { pullRequest?: string; status?: string; errorMessage?: string }[];
    };
    const latest = (data.tasks || []).find((t) => String(t.pullRequest) === String(pullRequest));
    return latest?.status === 'FAILED' ? latest.errorMessage || 'no reason given' : undefined;
  }

  async qualityGate({
    projectKey,
    pullRequest,
    branch,
  }: {
    projectKey: string;
    pullRequest?: string | number;
    branch?: string;
  }): Promise<QualityGateResult> {
    const params: Record<string, string | number | undefined> = {
      projectKey,
      pullRequest,
      branch,
    };

    const data = (await this.request('/api/qualitygates/project_status', params)) as SonarQualityGateResponse;
    const statusObj = data.projectStatus || data;
    return {
      status: statusObj.status || 'UNKNOWN',
      conditions: statusObj.conditions || [],
    };
  }
}
