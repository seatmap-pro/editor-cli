import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { RequestListener, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { EXIT_AUTH, EXIT_FAILURE, describeError } from '../cli/errors.js';
import { failureReason } from './answer.js';
import { ApiClient } from './client.js';

const PASSWORD = 'correct "horse" \\ battery staple';
const EDITOR = 'https://editor.example.com';
const SECRET = 'personal-secret';
const ACCESS = 'access-token';

const servers: Server[] = [];

async function listen(respond: RequestListener): Promise<string> {
  const server = createServer(respond);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function redirecting(status: number): Promise<{
  editor: string;
  other: string;
  arrived: string[];
}> {
  const arrived: string[] = [];
  const other = await listen((request, response) => {
    arrived.push(`${request.method} ${request.url}`);
    response.end(JSON.stringify({ success: true, token: 'issued elsewhere' }));
  });
  const editor = await listen((request, response) => {
    request.resume();
    if (request.method === 'GET') response.writeHead(401).end();
    else response.writeHead(status, { location: `${other}${request.url}` }).end();
  });
  return { editor, other, arrived };
}

const signedIn = (baseUrl: string): ApiClient =>
  new ApiClient({ baseUrl, token: ACCESS, refreshToken: SECRET });

const caughtFrom = (attempt: Promise<unknown>): Promise<unknown> =>
  attempt.then(
    () => undefined,
    (error: unknown) => error,
  );

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    servers.splice(0).map((server) => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    }),
  );
});

describe('a password, a sign-in code or a token', () => {
  it.each([
    ['a sign-in', 307, (client: ApiClient) => client.login('user@example.com', PASSWORD)],
    ['a sign-in', 308, (client: ApiClient) => client.login('user@example.com', PASSWORD)],
    [
      'a sign-in code',
      307,
      (client: ApiClient) => client.completeBrowserSignIn('code', 'verifier'),
    ],
    ['a sign-out', 307, (client: ApiClient) => client.logout()],
    ['a sign-out', 302, (client: ApiClient) => client.logout()],
    ['a new token', 307, (client: ApiClient) => client.signInWithPersonalToken('laptop', 30)],
    ['a revocation', 307, (client: ApiClient) => client.revokePersonalToken(12)],
  ])('stays with the instance when it answers %s with a %i redirect', async (_, status, act) => {
    const { editor, other, arrived } = await redirecting(status);

    await expect(act(signedIn(editor))).rejects.toThrow(
      `${editor} redirects to ${other}. Passwords and tokens are not sent on to another address.`,
    );

    expect(arrived).toEqual([]);
  });

  it.each([
    ['/sign-in?from=secret', '/sign-in'],
    [undefined, undefined],
  ])('is not sent on within the instance either, to %s', async (location, path) => {
    const arrived: string[] = [];
    const editor = await listen((request, response) => {
      arrived.push(`${request.method} ${request.url}`);
      request.resume();
      response.writeHead(307, location === undefined ? {} : { location }).end();
    });

    await expect(signedIn(editor).logout()).rejects.toThrow(
      `${editor} redirects to ${path === undefined ? 'another address' : `${editor}${path}`}. Passwords`,
    );

    expect(arrived).toEqual(['POST /api/auth/logout']);
  });

  it('stays with the instance when a renewal is redirected', async () => {
    const { editor, other, arrived } = await redirecting(307);
    const client = signedIn(editor);

    await expect(client.getJson('/api/venues/')).rejects.toMatchObject({
      message: `Could not renew the session with ${editor}: it redirects to ${other}`,
      hint: 'If that is the address of your editor, sign in to it with --url.',
    });

    expect(arrived).toEqual([]);
    expect(client.sessionRefreshToken).toBe(SECRET);
  });
});

describe('an instance that redirects', () => {
  it('is not waited for until it has sent the rest of its answer', async () => {
    let released: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => {
      released = resolve;
    });
    const editor = await listen((request, response) => {
      request.resume();
      response.on('close', released);
      response.writeHead(307, { location: EDITOR }).write('You are being redirected');
    });

    await expect(signedIn(editor).logout()).rejects.toThrow(`${editor} redirects to ${EDITOR}.`);

    await closed;
  });

  it('is named before it offers a sign-in through the browser', async () => {
    const editor = await listen((request, response) => {
      response.writeHead(301, { location: `${EDITOR}${request.url}` }).end();
    });

    await expect(signedIn(editor).offersBrowserSignIn()).rejects.toThrow(
      `${editor} redirects to ${EDITOR}.`,
    );
  });

  it('may send the browser on from its sign-in page', async () => {
    const editor = await listen((request, response) => {
      if (request.url === '/api/auth/cli') response.end('{"browser":true}');
      else if (request.url === '/welcome') response.end('<!doctype html>');
      else response.writeHead(302, { location: '/welcome' }).end();
    });

    await expect(signedIn(editor).offersBrowserSignIn()).resolves.toBe(true);
  });
});

describe('an answer to a sign-in', () => {
  const answering = (status: number, body: string): void => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body, { status })),
    );
  };
  const signIn = (): Promise<unknown> =>
    caughtFrom(new ApiClient({ baseUrl: EDITOR }).login('user@example.com', PASSWORD));

  it.each([200, 401])('that is not JSON is not quoted after HTTP %i', async (status) => {
    answering(status, `Not for ${PASSWORD}`);

    await expect(signIn()).resolves.toMatchObject({
      exitCode: EXIT_FAILURE,
      message: `${EDITOR} answered the sign-in with HTTP ${status} and something other than JSON`,
      hint: 'Check that --url is the address of an editor.',
    });
  });

  it('may give a reason that is not text', async () => {
    answering(401, JSON.stringify({ success: false, error: { code: 7 } }));

    await expect(signIn()).resolves.toMatchObject({
      exitCode: EXIT_AUTH,
      message: 'Login failed.',
    });
  });
});

describe('an error from an instance that repeats the request', () => {
  const asJson = (message: string): string => JSON.stringify({ message, error: message });
  const WORDS = ['horse', 'staple', SECRET, ACCESS];

  function repeatTheRequest(status: number, answer: (message: string) => string): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { headers: Record<string, string>; body?: string }) => {
        const message = `Rejected ${init.headers['Authorization'] ?? ''} ${init.body ?? ''}`;
        return new Response(answer(message), { status });
      }),
    );
  }

  it.each([
    ['a sign-in', 500, (client: ApiClient) => client.login('user@example.com', PASSWORD)],
    ['a refused sign-in', 401, (client: ApiClient) => client.login('user@example.com', PASSWORD)],
    ['a sign-in code', 500, (client: ApiClient) => client.completeBrowserSignIn(PASSWORD, SECRET)],
    ['a sign-out', 400, (client: ApiClient) => client.logout()],
    ['a new token', 403, (client: ApiClient) => client.signInWithPersonalToken('laptop', 30)],
    ['a renewal', 401, (client: ApiClient) => client.getJson('/api/venues/')],
    ['any other request', 404, (client: ApiClient) => client.getJson('/api/venues/')],
  ])('holds no secret after %s', async (_, status, act) => {
    repeatTheRequest(status, asJson);

    const reason = failureReason(await caughtFrom(act(signedIn(EDITOR))));

    expect(reason).toContain('[removed]');
    for (const word of WORDS) expect(reason).not.toContain(word);
  });

  it.each([
    ['in text', (message: string) => message],
    ['with the password as it was typed, twice', () => `Rejected ${PASSWORD}, ${PASSWORD}`],
  ])('holds no password after an answer %s', async (_, answer) => {
    repeatTheRequest(500, answer);

    const error = await caughtFrom(signedIn(EDITOR).login('user@example.com', PASSWORD));

    expect(describeError(error)).toContain('Rejected');
    expect(describeError(error)).toContain('[removed]');
    for (const word of WORDS) expect(describeError(error)).not.toContain(word);
  });
});
