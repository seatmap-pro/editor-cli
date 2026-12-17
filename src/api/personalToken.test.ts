import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiError, CliError, leavesWriteUnconfirmed } from '../cli/errors.js';
import { getProfile, resolveTarget, saveProfile } from '../config/profiles.js';
import type { Profile } from '../config/profiles.js';
import { ApiClient } from './client.js';
import { readIssuedToken } from './personalToken.js';
import { clientFor } from './targetClient.js';

const BASE_URL = 'https://editor.example.com';
const SECRET = 'personal-secret';
const ISSUED = {
  id: 12,
  name: 'laptop',
  token: SECRET,
  createdAt: '2030-01-01T12:00:00Z',
  expiresAt: '2030-04-01T12:00:00Z',
};
const HELD = { id: 12, name: 'laptop', expiresAt: ISSUED.expiresAt, secret: SECRET };
const WITH_TOKEN: Profile = {
  baseUrl: BASE_URL,
  token: 'token-access',
  refreshToken: SECRET,
  personalToken: HELD,
};

const reply = (status: number, body: object = {}): Response =>
  new Response(JSON.stringify(body), { status });

const refusal = (): Response => reply(401, { success: false, error: 'Invalid refresh token' });

function ordinaryRefreshToken(expiresAt: string): string {
  const encode = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { exp: Date.parse(expiresAt) / 1000 };
  return `${encode({ alg: 'HS256' })}.${encode(claims)}.signature`;
}

interface SentRequest {
  path: string;
  authorization: string | undefined;
  body: Record<string, unknown>;
}

function serve(respond: (request: SentRequest) => Response): SentRequest[] {
  const sent: SentRequest[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { headers?: Record<string, string>; body?: string } = {}) => {
      const request = {
        path: url.slice(BASE_URL.length),
        authorization: init.headers?.['Authorization'],
        body: JSON.parse(init.body ?? '{}') as Record<string, unknown>,
      };
      sent.push(request);
      return respond(request);
    }),
  );
  return sent;
}

const refreshTokensTried = (sent: SentRequest[]): unknown[] =>
  sent
    .filter((request) => request.path === '/api/auth/refresh')
    .map((request) => request.body['refreshToken']);

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-personal-token-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SEATMAP_CLI_CONFIG;
  rmSync(dir, { recursive: true, force: true });
});

describe('readIssuedToken', () => {
  it('takes the secret and the details the profile keeps', () => {
    expect(readIssuedToken(JSON.stringify(ISSUED))).toEqual(HELD);
  });

  it.each([
    ['text that is not JSON', '<html></html>'],
    ['an answer without an id', JSON.stringify({ ...ISSUED, id: undefined })],
    ['an id that is not a number', JSON.stringify({ ...ISSUED, id: '12' })],
    ['an answer without a name', JSON.stringify({ ...ISSUED, name: undefined })],
    ['an answer without a token', JSON.stringify({ ...ISSUED, token: undefined })],
    ['an empty token', JSON.stringify({ ...ISSUED, token: '' })],
    ['an answer without an expiry', JSON.stringify({ ...ISSUED, expiresAt: undefined })],
    ['an expiry that is not a date', JSON.stringify({ ...ISSUED, expiresAt: 'soon' })],
  ])('does not accept %s', (_, text) => {
    expect(readIssuedToken(text)).toBeUndefined();
  });
});

describe('signing in with a personal access token', () => {
  const signedIn = (options: { orgId?: number } = {}): ApiClient =>
    new ApiClient({
      baseUrl: BASE_URL,
      token: 'password-access',
      refreshToken: 'password-refresh',
      profileName: 'stage',
      ...options,
    });

  it('creates the token with the session at hand and goes on with the token', async () => {
    const sent = serve(({ path }) =>
      path === '/api/auth/tokens'
        ? reply(200, ISSUED)
        : reply(200, { success: true, token: 'token-access' }),
    );
    const client = signedIn({ orgId: 7 });

    await expect(client.signInWithPersonalToken('laptop', 30)).resolves.toEqual(HELD);

    expect(sent).toEqual([
      {
        path: '/api/auth/tokens',
        authorization: 'Bearer password-access',
        body: { name: 'laptop', expiresInDays: 30 },
      },
      { path: '/api/auth/refresh', authorization: undefined, body: { refreshToken: SECRET } },
    ]);
    expect(client.accessToken).toBe('token-access');
    expect(client.sessionRefreshToken).toBe(SECRET);
  });

  it('leaves the lifetime to the instance when none is given', async () => {
    const sent = serve(() => reply(200, { ...ISSUED, success: true }));

    await signedIn().signInWithPersonalToken('laptop', undefined);

    expect(sent[0]?.body).toEqual({ name: 'laptop' });
  });

  it('keeps the new token when the instance cannot exchange it yet', async () => {
    serve(({ path }) => (path === '/api/auth/tokens' ? reply(200, ISSUED) : reply(503)));
    const client = signedIn();

    await expect(client.signInWithPersonalToken('laptop', undefined)).resolves.toEqual(HELD);

    expect(client.accessToken).toBe('password-access');
    expect(client.sessionRefreshToken).toBe(SECRET);
  });

  describe('that the instance issues and then refuses', () => {
    const REFUSED = `${BASE_URL} refused the token it had just issued: Invalid refresh token`;

    function serveRefused(revocation: () => Response): SentRequest[] {
      return serve(({ path }) => {
        if (path === '/api/auth/tokens') return reply(200, ISSUED);
        return path === '/api/auth/tokens/12' ? revocation() : refusal();
      });
    }

    const errorFrom = (client: ApiClient): Promise<unknown> =>
      client.signInWithPersonalToken('laptop', undefined).catch((caught: unknown) => caught);

    it('revokes it and stays with the ordinary session', async () => {
      const sent = serveRefused(() => new Response(null, { status: 204 }));
      const client = signedIn();

      const error = await errorFrom(client);

      expect(error).toMatchObject({ message: REFUSED });
      expect(leavesWriteUnconfirmed(error)).toBe(false);
      expect(sent.at(-1)).toEqual({
        path: '/api/auth/tokens/12',
        authorization: 'Bearer password-access',
        body: {},
      });
      expect(client.accessToken).toBe('password-access');
      expect(client.sessionRefreshToken).toBe('password-refresh');
    });

    it('says when the instance did not confirm that', async () => {
      serveRefused(() => reply(500, { message: 'Internal server error' }));

      const error = await errorFrom(signedIn());

      expect(error).toMatchObject({
        message: `${REFUSED}\nRevoking it failed as well: Internal server error`,
      });
      expect(leavesWriteUnconfirmed(error)).toBe(true);
    });
  });

  describe('over a profile that another account signed in to', () => {
    const OTHER_ACCOUNT = { baseUrl: BASE_URL, token: 'other', refreshToken: 'other-refresh' };
    const noLongerValid = (): Response => reply(401, { message: 'The session is no longer valid' });

    beforeEach(() => {
      saveProfile('stage', OTHER_ACCOUNT);
    });

    it('never creates the token as that account', async () => {
      const sent = serve(noLongerValid);

      await expect(signedIn().signInWithPersonalToken('laptop', undefined)).rejects.toMatchObject({
        status: 401,
      });

      expect(sent.map((request) => request.path)).toEqual(['/api/auth/tokens']);
    });

    it('never goes on as that account after a refused token', async () => {
      const sent = serve(({ path, body }) => {
        if (path === '/api/auth/tokens') return reply(200, ISSUED);
        return body['refreshToken'] === 'other-refresh'
          ? reply(200, { success: true, token: 'other-access' })
          : noLongerValid();
      });
      const client = signedIn();

      await expect(client.signInWithPersonalToken('laptop', undefined)).rejects.toThrow(
        'Revoking it failed as well: The session is no longer valid',
      );

      expect(refreshTokensTried(sent)).toEqual([SECRET]);
      expect(client.accessToken).toBe('password-access');
      expect(client.sessionRefreshToken).toBe('password-refresh');
    });
  });

  it('hands a refusal on with its status', async () => {
    serve(() => reply(409, { message: 'The account has too many tokens' }));

    const attempt = signedIn().signInWithPersonalToken('laptop', undefined);

    await expect(attempt).rejects.toBeInstanceOf(ApiError);
    await expect(attempt).rejects.toMatchObject({ status: 409 });
  });

  it('does not repeat an answer it cannot use', async () => {
    serve(() => reply(200, { ...ISSUED, expiresAt: undefined }));
    const client = signedIn();

    const error: unknown = await client
      .signInWithPersonalToken('laptop', undefined)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).message).toBe(
      `${BASE_URL} answered with something other than a token`,
    );
    expect(client.sessionRefreshToken).toBe('password-refresh');
  });

  it('leaves the profile store to its caller', async () => {
    const before = { baseUrl: BASE_URL, token: 'other', refreshToken: 'other-refresh' };
    saveProfile('stage', before);
    serve(() => reply(200, { ...ISSUED, success: true }));

    await signedIn().signInWithPersonalToken('laptop', undefined);

    expect(getProfile('stage')).toEqual(before);
  });
});

describe('revoking a personal access token', () => {
  it('takes the answer of the instance for a confirmation', async () => {
    const sent = serve(() => new Response(null, { status: 204 }));

    await new ApiClient({ baseUrl: BASE_URL, token: 'access', orgId: 7 }).revokePersonalToken(12);

    expect(sent).toEqual([
      { path: '/api/auth/tokens/12', authorization: 'Bearer access', body: {} },
    ]);
  });

  it('does not take a web page for one', async () => {
    serve(() => new Response('<html>Sign in to the network</html>', { status: 200 }));

    await expect(
      new ApiClient({ baseUrl: BASE_URL, token: 'access' }).revokePersonalToken(12),
    ).rejects.toThrow('DELETE /api/auth/tokens/12 was answered with HTTP 200');
  });
});

describe('a request about personal access tokens', () => {
  const create = (client: ApiClient): Promise<unknown> =>
    client.signInWithPersonalToken('laptop', undefined);
  const revoke = (client: ApiClient): Promise<unknown> => client.revokePersonalToken(12);
  const list = (client: ApiClient): Promise<unknown> => client.activePersonalTokens();

  it.each([
    ['a new token', create],
    ['a revocation', revoke],
    ['the list', list],
  ])('gives up on %s that the instance never answers', async (_, act) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: { signal?: AbortSignal } = {}) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
          }),
      ),
    );

    await expect(
      act(new ApiClient({ baseUrl: BASE_URL, token: 'access', sessionTimeoutMs: 20 })),
    ).rejects.toThrow(`Cannot reach ${BASE_URL}: no answer within`);
  });

  it.each([
    ['a revocation', revoke, () => new Response(null, { status: 204 })],
    ['the list', list, () => reply(200, [])],
  ])('renews the session for %s', async (_, act, answer) => {
    const sent = serve(({ path, authorization }) => {
      if (path === '/api/auth/refresh') return reply(200, { success: true, token: 'renewed' });
      return authorization === 'Bearer renewed' ? answer() : reply(401);
    });

    await act(new ApiClient({ baseUrl: BASE_URL, token: 'ended', refreshToken: SECRET }));

    expect(sent.map(({ authorization }) => authorization)).toEqual([
      'Bearer ended',
      undefined,
      'Bearer renewed',
    ]);
  });
});

describe('a stored personal access token', () => {
  const ORDINARY = ordinaryRefreshToken('2030-01-01T14:00:00Z');
  const renewed = { success: true, token: 'renewed-access' };

  const holding = (refreshToken: string): ApiClient =>
    new ApiClient({ baseUrl: BASE_URL, token: 'held', refreshToken, profileName: 'stage' });

  it('says until when the sign-in lasts', () => {
    saveProfile('stage', WITH_TOKEN);
    const client = clientFor(resolveTarget({ profile: 'stage' }));

    expect(client.personalToken()).toEqual({
      id: 12,
      name: 'laptop',
      expiresAt: HELD.expiresAt,
    });
    expect(client.sessionExpiresAt()).toBe(Date.parse(HELD.expiresAt));
  });

  it('is renewed without losing its place in the profile', async () => {
    saveProfile('stage', WITH_TOKEN);
    serve(() => reply(200, renewed));

    await expect(clientFor(resolveTarget({ profile: 'stage' })).refreshSession()).resolves.toBe(
      'renewed',
    );

    expect(getProfile('stage')).toEqual({ ...WITH_TOKEN, token: 'renewed-access' });
  });

  it('is used by a process that still holds an ordinary session', async () => {
    saveProfile('stage', WITH_TOKEN);
    const sent = serve(() => reply(200, renewed));
    const client = holding(ORDINARY);

    expect(client.personalToken()?.id).toBe(12);
    await client.refreshSession();

    expect(refreshTokensTried(sent)).toEqual([SECRET]);
    expect(client.sessionRefreshToken).toBe(SECRET);
  });

  it('gives way to an ordinary session once it has expired', async () => {
    const expired = { ...HELD, expiresAt: '2029-12-31T12:00:00Z' };
    saveProfile('stage', { ...WITH_TOKEN, personalToken: expired });
    const sent = serve(() => reply(200, renewed));

    await holding(ORDINARY).refreshSession();

    expect(refreshTokensTried(sent)).toEqual([ORDINARY]);
  });

  it('is not overwritten by the session of another process', async () => {
    saveProfile('stage', WITH_TOKEN);
    const sent = serve(({ body }) =>
      body['refreshToken'] === SECRET
        ? refusal()
        : reply(200, { ...renewed, refreshToken: 'ordinary-again' }),
    );
    const client = holding(ORDINARY);

    await expect(client.refreshSession()).resolves.toBe('renewed');

    expect(refreshTokensTried(sent)).toEqual([SECRET, ORDINARY]);
    expect(client.sessionRefreshToken).toBe('ordinary-again');
    expect(getProfile('stage')).toEqual(WITH_TOKEN);
  });

  describe('after an earlier version wrote its session over the refresh token', () => {
    beforeEach(() => {
      saveProfile('stage', { ...WITH_TOKEN, token: 'ordinary-access', refreshToken: ORDINARY });
    });

    it.each([
      ['a new command', () => clientFor(resolveTarget({ profile: 'stage' }))],
      ['a process that holds that session', () => holding(ORDINARY)],
    ])('is used by %s', async (_, open) => {
      const sent = serve(() => reply(200, renewed));
      const client = open();

      expect(client.personalToken()?.id).toBe(12);
      await client.refreshSession();

      expect(refreshTokensTried(sent)).toEqual([SECRET]);
      expect(getProfile('stage')).toEqual({ ...WITH_TOKEN, token: 'renewed-access' });
    });

    it('is what a client without a session picks up', () => {
      const client = new ApiClient({ baseUrl: BASE_URL, profileName: 'stage' });

      client.requireAuth();

      expect(client.sessionRefreshToken).toBe(SECRET);
    });
  });

  it('stays with the instance that issued it', () => {
    saveProfile('stage', WITH_TOKEN);
    const elsewhere = new ApiClient({
      baseUrl: 'https://other.example.com',
      refreshToken: ORDINARY,
      profileName: 'stage',
    });

    expect(elsewhere.personalToken()).toBeUndefined();
    expect(elsewhere.freshestRefreshToken()).toBe(ORDINARY);
  });
});
