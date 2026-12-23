import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiError, AuthError, CliError, RenewalError } from '../cli/errors.js';
import { getProfile, saveProfile } from '../config/profiles.js';
import { ApiClient } from './client.js';

const BASE_URL = 'https://editor.example.com';

const answer = (status: number, body: object) =>
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));

const reply = (status: number, body: object = {}): Response =>
  new Response(JSON.stringify(body), { status });

function jwt(expiresAt: number, label: string): string {
  const encode = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256' })}.${encode({ exp: expiresAt, jti: label })}.signature`;
}

interface SentRequest {
  url: string;
  authorization: string | undefined;
  refreshToken: string | undefined;
}

function recordRequests(respond: (request: SentRequest) => Response | Promise<Response>): {
  sent: SentRequest[];
} {
  const sent: SentRequest[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { headers?: Record<string, string>; body?: unknown } = {}) => {
      const body =
        typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, string>) : {};
      const request = {
        url,
        authorization: init.headers?.['Authorization'],
        refreshToken: body['refreshToken'],
      };
      sent.push(request);
      return respond(request);
    }),
  );
  return { sent };
}

const refreshes = (sent: SentRequest[]): SentRequest[] =>
  sent.filter((request) => request.url.endsWith('/api/auth/refresh'));

function neverAnswer(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url: string, init: { signal?: AbortSignal } = {}) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
        }),
    ),
  );
}

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-client-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SEATMAP_CLI_CONFIG;
  rmSync(dir, { recursive: true, force: true });
});

describe('login', () => {
  it.each([401, 200])(
    'refuses wrong credentials answered with %i as an AuthError',
    async (status) => {
      answer(status, { success: false, error: 'Invalid username or password supplied' });
      const client = new ApiClient({ baseUrl: 'https://editor.example.com' });

      const refusal = client.login('user@example.com', 'wrong');

      await expect(refusal).rejects.toBeInstanceOf(AuthError);
      await expect(refusal).rejects.toThrow('Invalid username or password supplied');
    },
  );

  it('names the reason while the organization has sign-in switched off', async () => {
    answer(403, { success: false, error: 'Organization is disabled' });
    const client = new ApiClient({ baseUrl: 'https://editor.example.com' });

    const refusal = client.login('user@example.com', 'secret');

    await expect(refusal).rejects.toBeInstanceOf(AuthError);
    await expect(refusal).rejects.toMatchObject({
      message: 'Organization is disabled',
      hint: 'Ask an administrator of the organization to switch sign-in on again.',
    });
  });

  it.each([
    [500, { error: 'Internal Server Error' }],
    [403, { status: 403, error: 'Forbidden' }],
  ])('reports an answer %i that refuses no sign-in as an ApiError', async (status, body) => {
    answer(status, body);
    const client = new ApiClient({ baseUrl: 'https://editor.example.com' });

    await expect(client.login('user@example.com', 'secret')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('session refresh', () => {
  it('names the reason a 401 refusal gives', async () => {
    const refused = { success: false, error: 'Invalid refresh token' };
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('', { status: 401 }))
        .mockResolvedValueOnce(new Response(JSON.stringify(refused), { status: 401 })),
    );
    const client = new ApiClient({
      baseUrl: 'https://editor.example.com',
      token: 'expired-token',
      refreshToken: 'refused-refresh-token',
      persistTokens: false,
    });

    await expect(client.getJson('/api/venues/')).rejects.toThrow(
      'Authentication rejected by https://editor.example.com: Invalid refresh token',
    );
  });

  it.each([
    ['answers 502', () => new Response('<html>Bad Gateway</html>', { status: 502 }), /HTTP 502/],
    [
      'cannot be reached',
      () => {
        throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
      },
      /connect ECONNREFUSED/,
    ],
  ])('does not call a session ended while the instance %s', async (_, renewal, reason) => {
    const { sent } = recordRequests((request) =>
      request.url.endsWith('/api/auth/refresh') ? renewal() : reply(401),
    );
    const client = new ApiClient({
      baseUrl: BASE_URL,
      token: 'old-access',
      refreshToken: 'held',
      persistTokens: false,
    });

    const failure = client.putJson('/api/seatmap/5/', {});

    await expect(failure).rejects.toBeInstanceOf(RenewalError);
    await expect(failure).rejects.toThrow(reason);
    expect(refreshes(sent)).toHaveLength(1);
  });

  it('gives the reason of the attempt that may still succeed later', async () => {
    saveProfile('stage', { baseUrl: BASE_URL, token: 'access', refreshToken: 'stored' });
    recordRequests((request) => {
      if (!request.url.endsWith('/api/auth/refresh')) return reply(401);
      return request.refreshToken === 'held'
        ? reply(503, { error: 'Service Unavailable' })
        : reply(401, { success: false, error: 'Invalid refresh token' });
    });
    const client = new ApiClient({
      baseUrl: BASE_URL,
      token: 'old-access',
      refreshToken: 'held',
      profileName: 'stage',
    });

    await expect(client.getJson('/api/venues/')).rejects.toThrow(/HTTP 503/);
  });
});

describe('a session stored after the client was created', () => {
  it('is picked up by the next authentication check', () => {
    const client = new ApiClient({ baseUrl: BASE_URL, profileName: 'stage' });
    expect(client.hasSession()).toBe(false);
    expect(() => client.requireAuth()).toThrow(AuthError);

    saveProfile('stage', { baseUrl: BASE_URL, token: 'access', refreshToken: 'refresh' });

    expect(client.hasSession()).toBe(true);
    expect(() => client.requireAuth()).not.toThrow();
    expect(client.accessToken).toBe('access');
    expect(client.sessionRefreshToken).toBe('refresh');
  });

  it('is ignored when it belongs to another instance', () => {
    const client = new ApiClient({ baseUrl: BASE_URL, profileName: 'stage' });

    saveProfile('stage', { baseUrl: 'https://other.example.com', token: 'access' });

    expect(client.hasSession()).toBe(false);
  });

  it('does not replace a session the client already holds', () => {
    const client = new ApiClient({ baseUrl: BASE_URL, token: 'held', profileName: 'stage' });

    saveProfile('stage', { baseUrl: BASE_URL, token: 'stored' });

    expect(client.hasSession()).toBe(true);
    expect(client.accessToken).toBe('held');
  });
});

describe('renewing a session', () => {
  const renewed = { success: true, token: 'new-access', refreshToken: 'new-refresh' };

  it('stores the renewed tokens in the profile', async () => {
    saveProfile('stage', { baseUrl: BASE_URL, token: 'old-access', refreshToken: 'old-refresh' });
    recordRequests(() => reply(200, renewed));
    const client = new ApiClient({
      baseUrl: BASE_URL,
      token: 'old-access',
      refreshToken: 'old-refresh',
      profileName: 'stage',
    });

    await expect(client.refreshSession()).resolves.toBe('renewed');

    expect(getProfile('stage')).toMatchObject({ token: 'new-access', refreshToken: 'new-refresh' });
    expect(client.accessToken).toBe('new-access');
  });

  it('keeps a sign-in that was stored while it was renewing', async () => {
    const signIn = { baseUrl: BASE_URL, token: 'admin-access', refreshToken: 'admin-refresh' };
    saveProfile('stage', { baseUrl: BASE_URL, token: 'old-access', refreshToken: 'old-refresh' });
    recordRequests(() => {
      saveProfile('stage', signIn);
      return reply(200, renewed);
    });
    const client = new ApiClient({
      baseUrl: BASE_URL,
      token: 'old-access',
      refreshToken: 'old-refresh',
      profileName: 'stage',
    });

    await expect(client.refreshSession()).resolves.toBe('renewed');

    expect(getProfile('stage')).toEqual(signIn);
  });

  it('leaves a profile of another instance untouched', async () => {
    saveProfile('stage', {
      baseUrl: 'https://other.example.com',
      token: 'other-access',
      refreshToken: 'other-refresh',
    });
    const { sent } = recordRequests(() => reply(200, renewed));
    const client = new ApiClient({
      baseUrl: BASE_URL,
      token: 'old-access',
      refreshToken: 'old-refresh',
      profileName: 'stage',
    });

    await client.refreshSession();

    expect(sent.map((request) => request.refreshToken)).toEqual(['old-refresh']);
    expect(getProfile('stage')).toMatchObject({
      token: 'other-access',
      refreshToken: 'other-refresh',
    });
  });

  it('tries the refresh token that expires last first', async () => {
    const stale = jwt(1_000, 'stale');
    const fresh = jwt(9_000, 'fresh');
    saveProfile('stage', { baseUrl: BASE_URL, token: 'stored-access', refreshToken: fresh });
    const { sent } = recordRequests(() => reply(200, renewed));
    const client = new ApiClient({
      baseUrl: BASE_URL,
      token: 'old-access',
      refreshToken: stale,
      profileName: 'stage',
    });

    expect(client.freshestRefreshToken()).toBe(fresh);
    await client.refreshSession();

    expect(sent.map((request) => request.refreshToken)).toEqual([fresh]);
  });

  it('falls back to the stored refresh token when its own is refused', async () => {
    saveProfile('stage', { baseUrl: BASE_URL, token: 'stored-access', refreshToken: 'stored' });
    const { sent } = recordRequests((request) =>
      request.refreshToken === 'stored'
        ? reply(200, renewed)
        : reply(401, { success: false, error: 'Invalid refresh token' }),
    );
    const client = new ApiClient({
      baseUrl: BASE_URL,
      token: 'old-access',
      refreshToken: 'held',
      profileName: 'stage',
    });

    await expect(client.refreshSession()).resolves.toBe('renewed');

    expect(sent.map((request) => request.refreshToken)).toEqual(['held', 'stored']);
  });

  it('reports a refusal apart from an instance that cannot answer', async () => {
    const client = new ApiClient({
      baseUrl: BASE_URL,
      token: 'old-access',
      refreshToken: 'held',
      persistTokens: false,
    });

    recordRequests(() => reply(401, { success: false, error: 'Invalid refresh token' }));
    await expect(client.refreshSession()).resolves.toBe('refused');

    recordRequests(() => new Response('upstream unavailable', { status: 503 }));
    await expect(client.refreshSession()).resolves.toBe('unavailable');
  });

  it('sends a refresh token it holds and also finds in the store once', async () => {
    saveProfile('stage', { baseUrl: BASE_URL, token: 'old-access', refreshToken: 'held' });
    const { sent } = recordRequests(() =>
      reply(401, { success: false, error: 'Invalid refresh token' }),
    );
    const client = new ApiClient({
      baseUrl: BASE_URL,
      token: 'old-access',
      refreshToken: 'held',
      profileName: 'stage',
    });

    await expect(client.refreshSession()).resolves.toBe('refused');

    expect(sent).toHaveLength(1);
  });

  it('has nothing to renew without a refresh token', async () => {
    const { sent } = recordRequests(() => reply(200, renewed));
    const client = new ApiClient({ baseUrl: BASE_URL, token: 'access', persistTokens: false });

    await expect(client.refreshSession()).resolves.toBe('refused');
    expect(sent).toEqual([]);
  });

  it('renews once for requests that are rejected at the same time', async () => {
    const { sent } = recordRequests((request) => {
      if (request.url.endsWith('/api/auth/refresh')) return reply(200, renewed);
      return request.authorization === 'Bearer new-access'
        ? reply(200, { content: [] })
        : reply(401);
    });
    const client = new ApiClient({
      baseUrl: BASE_URL,
      token: 'old-access',
      refreshToken: 'held',
      persistTokens: false,
    });

    await Promise.all([
      client.getJson('/api/venues/'),
      client.getJson('/api/events'),
      client.getJson('/api/venues/3/schemas/'),
    ]);

    expect(refreshes(sent)).toHaveLength(1);
  });

  it('retries with a token that was renewed while the request was in flight', async () => {
    let releaseSlowRequest: (response: Response) => void = () => undefined;
    const { sent } = recordRequests((request) => {
      if (request.url.endsWith('/api/auth/refresh')) return reply(200, renewed);
      if (request.authorization === 'Bearer new-access') return reply(200, { content: [] });
      if (request.url.endsWith('/api/events')) {
        return new Promise<Response>((resolve) => {
          releaseSlowRequest = resolve;
        });
      }
      return reply(401);
    });
    const client = new ApiClient({
      baseUrl: BASE_URL,
      token: 'old-access',
      refreshToken: 'held',
      persistTokens: false,
    });

    const slow = client.getJson('/api/events');
    await client.getJson('/api/venues/');
    releaseSlowRequest(reply(401));
    await slow;

    expect(refreshes(sent)).toHaveLength(1);
  });
});

describe('an instance that takes a request and never answers', () => {
  const client = (): ApiClient =>
    new ApiClient({
      baseUrl: BASE_URL,
      token: 'access',
      refreshToken: 'held',
      persistTokens: false,
      sessionTimeoutMs: 20,
    });

  beforeEach(neverAnswer);

  it('counts as unavailable when the session is renewed', async () => {
    await expect(client().refreshSession()).resolves.toBe('unavailable');
  });

  it('ends the session check with the reason', async () => {
    const check = client().currentUser();

    await expect(check).rejects.toBeInstanceOf(CliError);
    await expect(check).rejects.toThrow(`Cannot reach ${BASE_URL}: no answer within`);
  });

  it('does not hold up a sign-out', async () => {
    await expect(client().logout()).rejects.toThrow(`Cannot reach ${BASE_URL}: no answer within`);
  });
});

describe('a sign-out', () => {
  const signedIn = (): ApiClient => new ApiClient({ baseUrl: BASE_URL, refreshToken: 'held' });

  it('sends the refresh token and settles with the answer', async () => {
    const { sent } = recordRequests(() => reply(200));

    await expect(signedIn().logout()).resolves.toBeUndefined();

    expect(sent).toEqual([
      { url: `${BASE_URL}/api/auth/logout`, authorization: undefined, refreshToken: 'held' },
    ]);
  });

  it('fails when the instance could not do it', async () => {
    recordRequests(() => reply(500, { message: 'Internal server error' }));

    await expect(signedIn().logout()).rejects.toBeInstanceOf(ApiError);
  });

  it('does not take a web page for a confirmation', async () => {
    recordRequests(() => new Response('<html>Sign in to the network</html>', { status: 200 }));

    await expect(signedIn().logout()).rejects.toThrow(
      `${BASE_URL} answered the sign-out with something other than JSON`,
    );
  });

  it('has nothing to send without a refresh token', async () => {
    const { sent } = recordRequests(() => reply(200));

    await new ApiClient({ baseUrl: BASE_URL, token: 'access' }).logout();

    expect(sent).toEqual([]);
  });
});

describe('a token that a header cannot carry', () => {
  it.each(['first\nsecond', 'first second', 'first\u2028second'])(
    'is refused before a request is sent, without being repeated',
    async (token) => {
      const { sent } = recordRequests(() => reply(200));
      const client = new ApiClient({ baseUrl: BASE_URL, token, signInHint: 'Set a valid token.' });

      const error: unknown = await client
        .getJson('/api/venues/')
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(AuthError);
      expect(error).toMatchObject({ hint: 'Set a valid token.' });
      expect((error as AuthError).message).not.toMatch(/first|second/);
      expect(sent).toEqual([]);
    },
  );
});

describe('an upload', () => {
  const renewed = { success: true, token: 'new-access', refreshToken: 'new-refresh' };

  function upload(): Promise<unknown> {
    const client = new ApiClient({
      baseUrl: BASE_URL,
      token: 'old-access',
      refreshToken: 'held',
      persistTokens: false,
      signInHint: 'Sign in again.',
    });
    const form = new FormData();
    form.append('file', new Blob(['plan']), 'plan.svg');
    return client.postForm('/api/venues/3/import/', form);
  }

  it('is repeated once the session is renewed', async () => {
    const { sent } = recordRequests((request) => {
      if (request.url.endsWith('/api/auth/refresh')) return reply(200, renewed);
      return request.authorization === 'Bearer new-access' ? reply(200, { id: 9 }) : reply(401);
    });

    await expect(upload()).resolves.toEqual({ id: 9 });

    expect(refreshes(sent)).toHaveLength(1);
    expect(sent).toHaveLength(3);
  });

  it('asks for a sign-in when the session has ended', async () => {
    recordRequests(() => reply(401, { success: false, error: 'Invalid refresh token' }));

    const failure = upload();

    await expect(failure).rejects.toBeInstanceOf(AuthError);
    await expect(failure).rejects.toMatchObject({ hint: 'Sign in again.' });
  });

  it('asks for no sign-in when the session could not be renewed', async () => {
    recordRequests((request) =>
      request.url.endsWith('/api/auth/refresh')
        ? new Response('upstream unavailable', { status: 503 })
        : reply(401),
    );

    await expect(upload()).rejects.toBeInstanceOf(RenewalError);
  });

  it('names an instance it cannot reach', async () => {
    const refused = new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(refused));

    const failure = upload();

    await expect(failure).rejects.toBeInstanceOf(CliError);
    await expect(failure).rejects.toThrow(`Cannot reach ${BASE_URL}: connect ECONNREFUSED`);
  });
});
