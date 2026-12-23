import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, AuthError, CliError } from '../cli/errors.js';
import { ApiClient } from './client.js';
import type { ApiClientOptions } from './client.js';

const BASE_URL = 'https://editor.example.com';
const SESSION = {
  success: true,
  token: 'access',
  refreshToken: 'refresh',
  user: { id: 1, email: 'user@example.com', organizationName: 'Example' },
};

function answerWith(status: number, body: object | string): ReturnType<typeof vi.fn> {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response(text, { status }));
  vi.stubGlobal('fetch', fetched);
  return fetched;
}

function answerThatStalls(status: number): void {
  const stalled = new ReadableStream({
    start: (controller) => controller.error(new DOMException('aborted', 'TimeoutError')),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(stalled, { status })),
  );
}

function neverAnswer(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url: string, { signal }: RequestInit) =>
        new Promise((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason));
        }),
    ),
  );
}

function client(options: Partial<ApiClientOptions> = {}): ApiClient {
  return new ApiClient({
    baseUrl: BASE_URL,
    token: 'earlier',
    refreshToken: 'earlier',
    orgId: 7,
    ...options,
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('an instance that takes the request and never answers', () => {
  it.each([
    ['the question whether it offers the sign-in', (c: ApiClient) => c.offersBrowserSignIn()],
    ['the exchange of a code', (c: ApiClient) => c.completeBrowserSignIn('one-time', 'verifier')],
  ])('ends %s with the reason', async (_, request) => {
    neverAnswer();

    await expect(request(client({ sessionTimeoutMs: 20 }))).rejects.toThrow(
      `Cannot reach ${BASE_URL}: no answer within 0.02 seconds`,
    );
  });
});

describe('offersBrowserSignIn', () => {
  it('asks the instance without the session or the organization', async () => {
    const fetched = answerWith(200, { browser: true });

    await expect(client().offersBrowserSignIn()).resolves.toBe(true);

    const requests = fetched.mock.calls as [string, RequestInit][];
    expect(requests.map(([url, init]) => `${init.method} ${url}`)).toEqual([
      `GET ${BASE_URL}/api/auth/cli`,
      `GET ${BASE_URL}/app/cli/sign-in`,
    ]);
    expect(requests.map(([, init]) => init.headers)).toEqual([
      { Accept: 'application/json' },
      { Accept: 'text/html' },
    ]);
  });

  it.each([
    ['an instance without the endpoint', 404, { status: 404 }],
    ['an instance that has it switched off', 200, { browser: false }],
    ['a page instead of an answer', 200, '<!doctype html>'],
  ])('is false for %s', async (_, status, body) => {
    answerWith(status, body);

    await expect(client().offersBrowserSignIn()).resolves.toBe(false);
  });

  it.each([
    ['is false', 404, false],
    ['leaves it to the browser', 403, true],
  ])('%s where the sign-in page answers with HTTP %i', async (_, status, offered) => {
    answerWith(status, '').mockResolvedValueOnce(new Response('{"browser":true}'));

    await expect(client().offersBrowserSignIn()).resolves.toBe(offered);
  });

  it.each([401, 403, 429, 503])(
    'does not take an instance that answers with HTTP %i for an older one',
    async (status) => {
      answerWith(status, 'refused');

      await expect(client().offersBrowserSignIn()).rejects.toMatchObject({ status });
    },
  );

  it('names the instance whose answer never ends', async () => {
    answerThatStalls(200);

    await expect(client().offersBrowserSignIn()).rejects.toThrow(
      `Cannot reach ${BASE_URL}: no answer within 15 seconds`,
    );
  });
});

describe('completeBrowserSignIn', () => {
  it('trades the code and its verifier for a session', async () => {
    const fetched = answerWith(200, SESSION);
    const signedIn = client();

    const response = await signedIn.completeBrowserSignIn('one-time', 'verifier');

    const [url, init] = fetched.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE_URL}/api/auth/cli/session`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ code: 'one-time', codeVerifier: 'verifier' });
    expect(init.headers).not.toHaveProperty('Authorization');
    expect(response.user?.email).toBe('user@example.com');
    expect(signedIn.accessToken).toBe('access');
    expect(signedIn.sessionRefreshToken).toBe('refresh');
  });

  it('returns only the user fields the tool names', async () => {
    answerWith(200, { ...SESSION, user: { ...SESSION.user, privateKey: 'hidden' } });

    const response = await client().completeBrowserSignIn('one-time', 'verifier');

    expect(JSON.stringify(response)).not.toContain('hidden');
  });

  it.each([
    [400, { status: 'BAD_REQUEST' }],
    [403, { success: false }],
  ])('reports a code refused with HTTP %i', async (status, body) => {
    answerWith(status, body);
    const refused = client();

    await expect(refused.completeBrowserSignIn('expired', 'verifier')).rejects.toThrow(
      new AuthError(
        'The sign-in code is not valid or has expired.',
        'Run the command again for a new link.',
      ),
    );
    expect(refused.accessToken).toBe('earlier');
  });

  it.each([
    ['a proxy that refuses the request', 403, '<html>Forbidden</html>'],
    ['a gateway that refuses it in JSON', 403, { message: 'Forbidden' }],
    ['a page with HTTP 400', 400, '<html>Bad Request</html>'],
    ['a failing instance', 500, { success: false }],
  ])('does not blame the code for %s', async (_, status, body) => {
    answerWith(status, body);

    await expect(client().completeBrowserSignIn('one-time', 'verifier')).rejects.toBeInstanceOf(
      ApiError,
    );
  });

  it('names the instance whose answer never ends', async () => {
    answerThatStalls(200);

    await expect(client().completeBrowserSignIn('one-time', 'verifier')).rejects.toThrow(
      `Cannot reach ${BASE_URL}: no answer within 15 seconds`,
    );
  });

  it.each([
    ['a page', '<!doctype html>'],
    ['an answer without a token', { success: true }],
    ['an answer with an empty token', { success: true, token: '' }],
    ['an answer that is no success', { token: 'access' }],
  ])('does not take %s for a session', async (_, body) => {
    answerWith(200, body);

    await expect(client().completeBrowserSignIn('one-time', 'verifier')).rejects.toThrow(
      new CliError(`${BASE_URL} answered with something other than a session`),
    );
  });
});
