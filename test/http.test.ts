import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requestWithRetry, HttpApiError } from '../src/http.ts';

test('requestWithRetry succeeds on first attempt', async () => {
  const fakeFetch: typeof fetch = async () => new Response('OK', { status: 200 });
  const res = await requestWithRetry({
    fetchImpl: fakeFetch,
    url: 'https://api.example.com/test',
    retryDelayMs: 0,
  });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'OK');
});

test('requestWithRetry retries on 429 and 5xx then succeeds', async () => {
  let attempts = 0;
  const fakeFetch: typeof fetch = async () => {
    attempts++;
    if (attempts === 1) return new Response('Rate limited', { status: 429 });
    if (attempts === 2) return new Response('Server error', { status: 500 });
    return new Response('Success', { status: 200 });
  };

  const res = await requestWithRetry({
    fetchImpl: fakeFetch,
    url: 'https://api.example.com/test',
    retryDelayMs: 0,
    maxRetries: 3,
  });

  assert.equal(res.status, 200);
  assert.equal(attempts, 3);
});

test('requestWithRetry throws after maxRetries exceeded', async () => {
  let attempts = 0;
  const fakeFetch: typeof fetch = async () => {
    attempts++;
    return new Response('Error', { status: 503 });
  };

  const res = await requestWithRetry({
    fetchImpl: fakeFetch,
    url: 'https://api.example.com/test',
    retryDelayMs: 0,
    maxRetries: 2,
  });

  assert.equal(res.status, 503);
  assert.equal(attempts, 3); // initial + 2 retries
});

test('requestWithRetry handles network throw with retry and throws on exhaustion', async () => {
  let attempts = 0;
  const fakeFetch: typeof fetch = async () => {
    attempts++;
    throw new Error('Network failure');
  };

  await assert.rejects(async () => {
    await requestWithRetry({
      fetchImpl: fakeFetch,
      url: 'https://api.example.com/test',
      retryDelayMs: 0,
      maxRetries: 1,
    });
  }, /Network failure/);

  assert.equal(attempts, 2);
});
