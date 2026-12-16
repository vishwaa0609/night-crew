import test from 'node:test';
import assert from 'node:assert/strict';
import { SonarClient, SonarApiError } from '../src/sonar/client.ts';

test('SonarClient pagination over two pages', async () => {
  const requests: string[] = [];
  const fakeFetch: typeof fetch = async (url: any) => {
    requests.push(String(url));
    const u = new URL(String(url));
    const p = u.searchParams.get('p') || '1';

    if (p === '1') {
      return new Response(
        JSON.stringify({
          total: 2,
          issues: [
            {
              key: 'ISSUE-1',
              rule: 'rule:1',
              severity: 'MAJOR',
              type: 'BUG',
              message: 'Bug 1',
              component: 'my-proj:src/file1.ts',
              line: 10,
            },
          ],
        }),
        { status: 200 }
      );
    } else {
      return new Response(
        JSON.stringify({
          total: 2,
          issues: [
            {
              key: 'ISSUE-2',
              rule: 'rule:2',
              severity: 'MINOR',
              type: 'CODE_SMELL',
              message: 'Smell 2',
              component: 'my-proj:src/file2.ts',
              line: 20,
            },
          ],
        }),
        { status: 200 }
      );
    }
  };

  const client = new SonarClient({
    host: 'https://sonarcloud.io',
    token: 'secret-token-xyz',
    fetchImpl: fakeFetch,
    retryDelayMs: 0,
  });

  const issues = await client.listOpenIssues({
    projectKey: 'my-proj',
    organization: 'my-org',
    pageSize: 1,
  });

  assert.equal(issues.length, 2);
  assert.equal(issues[0].key, 'ISSUE-1');
  assert.equal(issues[0].file, 'src/file1.ts');
  assert.equal(issues[1].key, 'ISSUE-2');
  assert.equal(issues[1].file, 'src/file2.ts');
  assert.equal(requests.length, 2);
});

test('SonarClient retry after one 429 and error without token in message', async () => {
  let attempts = 0;
  const token = 'super-secret-sonar-token';
  const fakeFetch: typeof fetch = async (url: any, options: any) => {
    attempts++;
    // verify token is in header
    assert.equal(options.headers.Authorization, `Bearer ${token}`);

    if (attempts === 1) {
      return new Response('Too Many Requests', { status: 429 });
    }
    return new Response(JSON.stringify({ total: 0, issues: [] }), { status: 200 });
  };

  const client = new SonarClient({
    host: 'https://sonarcloud.io',
    token,
    fetchImpl: fakeFetch,
    retryDelayMs: 0,
  });

  const issues = await client.listOpenIssues({
    projectKey: 'my-proj',
    organization: 'my-org',
  });

  assert.equal(issues.length, 0);
  assert.equal(attempts, 2);

  // Test error without token in the message
  const failingFetch: typeof fetch = async () => {
    return new Response('Internal Server Error', { status: 500 });
  };

  const failingClient = new SonarClient({
    host: 'https://sonarcloud.io',
    token,
    fetchImpl: failingFetch,
    retryDelayMs: 0,
  });

  await assert.rejects(async () => {
    await failingClient.listOpenIssues({
      projectKey: 'my-proj',
      organization: 'my-org',
    });
  }, (err: any) => {
    assert.ok(err instanceof SonarApiError);
    assert.equal(err.status, 500);
    assert.equal(err.message.includes(token), false);
    return true;
  });
});

test('SonarClient quality gate with pullRequest param', async () => {
  let requestedUrl = '';
  const fakeFetch: typeof fetch = async (url: any) => {
    requestedUrl = String(url);
    return new Response(
      JSON.stringify({
        projectStatus: {
          status: 'OK',
          conditions: [{ metricKey: 'bugs', status: 'OK' }],
        },
      }),
      { status: 200 }
    );
  };

  const client = new SonarClient({
    host: 'https://sonarcloud.io',
    token: 'token',
    fetchImpl: fakeFetch,
    retryDelayMs: 0,
  });

  const res = await client.qualityGate({
    projectKey: 'my-proj',
    pullRequest: '123',
  });

  assert.equal(res.status, 'OK');
  assert.equal(res.conditions.length, 1);
  assert.ok(requestedUrl.includes('pullRequest=123'));
});
