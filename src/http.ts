export class HttpApiError extends Error {
  constructor(public status: number, public endpoint: string, message?: string) {
    super(message || `API error: status ${status} at ${endpoint}`);
    this.name = 'HttpApiError';
  }
}

export interface RequestWithRetryOptions {
  fetchImpl?: typeof fetch;
  url: string | URL;
  init?: RequestInit;
  retryDelayMs?: number;
  maxRetries?: number;
}

export async function requestWithRetry({
  fetchImpl = fetch,
  url,
  init,
  retryDelayMs = 500,
  maxRetries = 3,
}: RequestWithRetryOptions): Promise<Response> {
  const endpoint = typeof url === 'string' ? url : url.toString();
  let attempts = 0;
  const maxAttempts = maxRetries + 1; // initial + maxRetries

  while (attempts < maxAttempts) {
    attempts++;
    try {
      const response = await fetchImpl(url, init);

      if (response.status === 429 || (response.status >= 500 && response.status < 600)) {
        if (attempts < maxAttempts) {
          const delay = retryDelayMs * Math.pow(2, attempts - 1);
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
      }

      return response;
    } catch (err: unknown) {
      if (attempts >= maxAttempts) {
        throw err;
      }
      const delay = retryDelayMs * Math.pow(2, attempts - 1);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  // Fallback response if loop finishes without returning/throwing
  return fetchImpl(url, init);
}
