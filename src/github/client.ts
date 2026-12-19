import { requestWithRetry, HttpApiError } from '../http.js';

export class GitHubApiError extends HttpApiError {
  constructor(status: number, endpoint: string) {
    super(status, endpoint, `GitHub API error: status ${status} at ${endpoint}`);
    this.name = 'GitHubApiError';
  }
}

export interface CreatePullRequestParams {
  head: string;
  base: string;
  title: string;
  body?: string;
  draft?: boolean;
}

export interface PullRequestResult {
  number: number;
  url: string;
}

export interface CreateIssueParams {
  title: string;
  body?: string;
  labels?: string[];
}

export class GitHubClient {
  private token: string;
  private repo: string;
  private fetchImpl: typeof fetch;
  private retryDelayMs: number;
  private apiBase: string;

  constructor({
    token,
    repo,
    fetchImpl = fetch,
    retryDelayMs = 500,
    apiBase = 'https://api.github.com',
  }: {
    token: string;
    repo: string;
    fetchImpl?: typeof fetch;
    retryDelayMs?: number;
    apiBase?: string;
  }) {
    this.token = token;
    this.repo = repo;
    this.fetchImpl = fetchImpl;
    this.retryDelayMs = retryDelayMs;
    this.apiBase = apiBase.replace(/\/$/, '');
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    params?: Record<string, string | number | undefined>
  ): Promise<unknown> {
    const url = new URL(`${this.apiBase}${path}`);
    if (params) {
      for (const [key, val] of Object.entries(params)) {
        if (val !== undefined) {
          url.searchParams.set(key, String(val));
        }
      }
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };

    const init: RequestInit = {
      method,
      headers,
    };

    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    const response = await requestWithRetry({
      fetchImpl: this.fetchImpl,
      url,
      init,
      retryDelayMs: this.retryDelayMs,
    });

    if (!response.ok) {
      throw new GitHubApiError(response.status, path);
    }

    const text = await response.text();
    if (!text) {
      return {};
    }
    return JSON.parse(text);
  }

  async createPullRequest({
    head,
    base,
    title,
    body,
    draft,
  }: CreatePullRequestParams): Promise<PullRequestResult> {
    const data = (await this.request('POST', `/repos/${this.repo}/pulls`, {
      head,
      base,
      title,
      body,
      draft,
    })) as { number: number; html_url?: string; url?: string };

    return {
      number: data.number,
      url: data.html_url || data.url || '',
    };
  }

  async findOpenPullRequestByHead(head: string): Promise<PullRequestResult | undefined> {
    // GitHub filters by head only in "owner:branch" form; a bare branch name is ignored and every
    // open pull request comes back. Match the branch name as well, to be safe.
    const owner = this.repo.split('/')[0];
    const data = (await this.request('GET', `/repos/${this.repo}/pulls`, undefined, {
      state: 'open',
      head: head.includes(':') ? head : `${owner}:${head}`,
    })) as Array<{ number: number; html_url?: string; url?: string; head?: { ref?: string } }>;

    if (!Array.isArray(data)) {
      return undefined;
    }
    const branch = head.includes(':') ? head.split(':')[1] : head;
    const pr = data.find((p) => p.head?.ref === branch);
    if (!pr) {
      return undefined;
    }
    return {
      number: pr.number,
      url: pr.html_url || pr.url || '',
    };
  }

  async closePullRequest(number: number): Promise<void> {
    await this.request('PATCH', `/repos/${this.repo}/pulls/${number}`, { state: 'closed' });
  }

  async addLabels(number: number, labels: string[]): Promise<void> {
    await this.request('POST', `/repos/${this.repo}/issues/${number}/labels`, {
      labels,
    });
  }

  async commentOnIssue(number: number, body: string): Promise<void> {
    await this.request('POST', `/repos/${this.repo}/issues/${number}/comments`, {
      body,
    });
  }

  async createIssue({ title, body, labels }: CreateIssueParams): Promise<PullRequestResult> {
    const data = (await this.request('POST', `/repos/${this.repo}/issues`, {
      title,
      body,
      labels,
    })) as { number: number; html_url?: string; url?: string };

    return {
      number: data.number,
      url: data.html_url || data.url || '',
    };
  }
}
