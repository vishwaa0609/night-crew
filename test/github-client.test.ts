import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHubClient, GitHubApiError } from '../src/github/client.ts';

test('GitHubClient createPullRequest and findOpenPullRequestByHead', async () => {
  const requests: { method: string; url: string; body?: any }[] = [];
  const token = 'ghp_secrettoken123';

  const fakeFetch: typeof fetch = async (url: any, init: any) => {
    requests.push({
      method: init?.method || 'GET',
      url: String(url),
      body: init?.body ? JSON.parse(init.body) : undefined,
    });

    const u = new URL(String(url));
    if (u.pathname.endsWith('/pulls') && init?.method === 'POST') {
      return new Response(
        JSON.stringify({
          number: 42,
          html_url: 'https://github.com/org/repo/pull/42',
        }),
        { status: 201 }
      );
    }
    if (u.pathname.endsWith('/pulls') && init?.method === 'GET') {
      // Like GitHub: "owner:branch" filters; a bare branch name is ignored and all open PRs return.
      const head = u.searchParams.get('head') || '';
      const all = [
        { number: 1, html_url: 'https://github.com/org/repo/pull/1', head: { ref: 'older-branch' } },
        { number: 42, html_url: 'https://github.com/org/repo/pull/42', head: { ref: 'feature-branch' } },
      ];
      const list = head.includes(':') ? all.filter((p) => `org:${p.head.ref}` === head) : all;
      return new Response(JSON.stringify(list), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  };

  const client = new GitHubClient({
    token,
    repo: 'org/repo',
    fetchImpl: fakeFetch,
    retryDelayMs: 0,
  });

  const pr = await client.createPullRequest({
    head: 'feature-branch',
    base: 'main',
    title: 'Fix issue',
    body: 'Details here',
    draft: true,
  });

  assert.equal(pr.number, 42);
  assert.equal(pr.url, 'https://github.com/org/repo/pull/42');

  const found = await client.findOpenPullRequestByHead('feature-branch');
  assert.ok(found);
  assert.equal(found?.number, 42);
  assert.ok(requests.some((r) => r.url.includes('head=org%3Afeature-branch')));

  const notFound = await client.findOpenPullRequestByHead('other-branch');
  assert.equal(notFound, undefined);
});

test('GitHubClient addLabels, commentOnIssue, createIssue and error without token', async () => {
  const token = 'secret-github-token';
  const requests: { method: string; url: string; headers: any }[] = [];

  const fakeFetch: typeof fetch = async (url: any, init: any) => {
    requests.push({
      method: init?.method || 'GET',
      url: String(url),
      headers: init?.headers,
    });

    const u = new URL(String(url));
    if (u.pathname.includes('/labels')) {
      return new Response(JSON.stringify([{ name: 'bug' }]), { status: 200 });
    }
    if (u.pathname.includes('/comments')) {
      return new Response(JSON.stringify({ id: 1 }), { status: 201 });
    }
    if (u.pathname.endsWith('/issues') && init?.method === 'POST') {
      return new Response(
        JSON.stringify({
          number: 100,
          html_url: 'https://github.com/org/repo/issues/100',
        }),
        { status: 201 }
      );
    }
    if (u.pathname.includes('/error-endpoint')) {
      return new Response('Unauthorized', { status: 401 });
    }
    return new Response('OK', { status: 200 });
  };

  const client = new GitHubClient({
    token,
    repo: 'org/repo',
    fetchImpl: fakeFetch,
    retryDelayMs: 0,
  });

  await client.addLabels(42, ['bug', 'enhancement']);
  await client.commentOnIssue(42, 'Looks good!');
  const issue = await client.createIssue({
    title: 'New bug',
    body: 'Bug description',
    labels: ['bug'],
  });

  assert.equal(issue.number, 100);
  assert.equal(issue.url, 'https://github.com/org/repo/issues/100');

  // Verify headers
  assert.equal(requests[0].headers.Authorization, `Bearer ${token}`);
  assert.equal(requests[0].headers.Accept, 'application/vnd.github+json');
  assert.equal(requests[0].headers['X-GitHub-Api-Version'], '2022-11-28');

  // Test error handling without token in message
  const errorClient = new GitHubClient({
    token,
    repo: 'org/repo',
    fetchImpl: fakeFetch,
    retryDelayMs: 0,
  });

  // Test custom error endpoint via internal or custom fetch
  const failingFetch: typeof fetch = async () => new Response('Bad Gateway', { status: 502 });
  const failingClient = new GitHubClient({
    token,
    repo: 'org/repo',
    fetchImpl: failingFetch,
    retryDelayMs: 0,
  });

  await assert.rejects(async () => {
    await failingClient.createIssue({ title: 'fail' });
  }, (err: any) => {
    assert.ok(err instanceof GitHubApiError);
    assert.equal(err.status, 502);
    assert.equal(err.message.includes(token), false);
    return true;
  });
});

test('GitHubClient closePullRequest sends state closed', async () => {
  const seen: any[] = [];
  const fakeFetch: typeof fetch = async (url: any, init: any) => {
    seen.push({ method: init?.method, url: String(url), body: init?.body ? JSON.parse(init.body) : undefined });
    return new Response(JSON.stringify({ number: 7, state: 'closed' }), { status: 200 });
  };
  const client = new GitHubClient({ token: 't', repo: 'org/repo', fetchImpl: fakeFetch, retryDelayMs: 0 });
  await client.closePullRequest(7);
  assert.equal(seen[0].method, 'PATCH');
  assert.ok(seen[0].url.endsWith('/repos/org/repo/pulls/7'));
  assert.deepEqual(seen[0].body, { state: 'closed' });
});
