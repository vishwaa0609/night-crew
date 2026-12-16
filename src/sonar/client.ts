export class SonarApiError extends Error {
  constructor(public status: number, public endpoint: string) {
    super(`Sonar API error: status ${status} at ${endpoint}`);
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

export interface QualityGateResult {
  status: string;
  conditions: Array<any>;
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

  private async request(path: string, params: Record<string, string | number | undefined> = {}): Promise<any> {
    const url = new URL(path, this.host);
    for (const [key, val] of Object.entries(params)) {
      if (val !== undefined) {
        url.searchParams.set(key, String(val));
      }
    }

    let attempts = 0;
    const maxAttempts = 4; // initial + 3 retries

    while (attempts < maxAttempts) {
      attempts++;
      try {
        const response = await this.fetchImpl(url.toString(), {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: 'application/json',
          },
        });

        if (response.status === 429 || (response.status >= 500 && response.status < 600)) {
          if (attempts < maxAttempts) {
            const delay = this.retryDelayMs * Math.pow(2, attempts - 1);
            await new Promise((resolve) => setTimeout(resolve, delay));
            continue;
          }
        }

        if (!response.ok) {
          throw new SonarApiError(response.status, path);
        }

        return await response.json();
      } catch (err: any) {
        if (err instanceof SonarApiError) {
          throw err;
        }
        if (attempts >= maxAttempts) {
          throw err;
        }
        const delay = this.retryDelayMs * Math.pow(2, attempts - 1);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    throw new SonarApiError(500, path);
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
      const data = await this.request('/api/issues/search', {
        componentKeys: projectKey,
        organization,
        resolved: 'false',
        ps: pageSize,
        p,
      });

      const rawIssues = data.issues || [];
      const total = data.total ?? rawIssues.length;

      for (const raw of rawIssues) {
        // component is formatted like "projectKey:path/to/file.ts"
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

    const data = await this.request('/api/qualitygates/project_status', params);
    const statusObj = data.projectStatus || data;
    return {
      status: statusObj.status,
      conditions: statusObj.conditions || [],
    };
  }
}
