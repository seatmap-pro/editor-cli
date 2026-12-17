import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UsageError } from '../cli/errors.js';
import { configureOutput } from '../cli/output.js';
import { getProfile, readConfig, saveProfile } from '../config/profiles.js';
import type { Profile } from '../config/profiles.js';
import { loginCommand } from './auth.js';
import { tokenName } from './tokenSignIn.js';

const STAGING = 'https://editor.staging.example.com';
const OTHER = 'https://editor.other.example.com';
const SECRET = 'new-personal-secret';
const EARLIER_SECRET = 'earlier-personal-secret';
const NAME = tokenName('staging');

const ISSUED = {
  id: 31,
  name: NAME,
  token: SECRET,
  createdAt: '2030-01-01T12:00:00Z',
  expiresAt: '2030-04-01T12:00:00Z',
};
const EARLIER: Profile = {
  baseUrl: STAGING,
  token: 'earlier-access',
  refreshToken: EARLIER_SECRET,
  personalToken: {
    id: 12,
    name: 'earlier token',
    expiresAt: '2030-02-01T12:00:00Z',
    secret: EARLIER_SECRET,
  },
  user: { id: 1, email: 'user@example.com' },
};

const reply = (status: number, body: object = {}): Response =>
  new Response(JSON.stringify(body), { status });

const ORDINARY_SESSION = { token: 'password-access', refreshToken: 'password-refresh' };
const LOGGED_IN = {
  success: true,
  ...ORDINARY_SESSION,
  user: { id: 1, email: 'user@example.com' },
};

interface Sent {
  url: string;
  body: Record<string, unknown>;
}

type Answer = (request: Sent) => Response;

interface Routes {
  login?: Answer;
  tokens?: Answer;
  refresh?: Answer;
  logout?: Answer;
}

const ROUTES: Required<Routes> = {
  login: () => reply(200, LOGGED_IN),
  tokens: () => reply(200, ISSUED),
  refresh: () => reply(200, { success: true, token: 'token-access' }),
  logout: () => reply(200),
};

function serve(routes: Routes = {}): Sent[] {
  const sent: Sent[] = [];
  const answers = { ...ROUTES, ...routes };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body?: string } = {}) => {
      const request = { url, body: JSON.parse(init.body ?? '{}') as Record<string, unknown> };
      sent.push(request);
      const route = new URL(url).pathname.split('/')[3] as keyof Routes;
      return answers[route](request);
    }),
  );
  return sent;
}

const paths = (sent: Sent[]): string[] => sent.map(({ url }) => new URL(url).pathname);

function login(...extra: string[]): Promise<void> {
  return loginCommand([
    '--profile=staging',
    `--url=${STAGING}`,
    '--email=user@example.com',
    '--password=secret',
    ...extra,
  ]);
}

let dir: string;
let out: string;
let err: string;

function refuseToStore(): void {
  mkdirSync(join(dir, `cli.json.${process.pid}.tmp`), { recursive: true });
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2030, 0, 1, 12, 0, 0), toFake: ['Date'] });
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-token-sign-in-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
  for (const name of ['SEATMAP_PROFILE', 'SEATMAP_API_URL', 'SEATMAP_TOKEN']) {
    delete process.env[name];
  }
  out = '';
  err = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    err += String(chunk);
    return true;
  });
});

afterEach(() => {
  configureOutput({ json: false, verbose: false });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.SEATMAP_CLI_CONFIG;
  rmSync(dir, { recursive: true, force: true });
});

describe('tokenName', () => {
  it('names the computer and the profile', () => {
    expect(tokenName('stage', 'workshop.local')).toBe('seatmap CLI on workshop.local (stage)');
  });

  it('stays within what an instance accepts', () => {
    expect(tokenName('a\n\tb', 'workshop')).toBe('seatmap CLI on workshop (a b)');
    expect(tokenName('stage', 'w'.repeat(200))).toHaveLength(100);
    expect(tokenName('stage', `${'w'.repeat(84)}\u{1F3AB}`)).toBe(
      `seatmap CLI on ${'w'.repeat(84)}`,
    );
  });
});

describe('login', () => {
  it('signs in with a personal access token of its own', async () => {
    const sent = serve();

    await login();

    expect(sent.map(({ url, body }) => [url, body])).toEqual([
      [`${STAGING}/api/auth/login`, { username: 'user@example.com', password: 'secret' }],
      [`${STAGING}/api/auth/tokens`, { name: NAME }],
      [`${STAGING}/api/auth/refresh`, { refreshToken: SECRET }],
    ]);
    expect(getProfile('staging')).toEqual({
      baseUrl: STAGING,
      token: 'token-access',
      refreshToken: SECRET,
      personalToken: { id: 31, name: NAME, expiresAt: ISSUED.expiresAt, secret: SECRET },
      user: { id: 1, email: 'user@example.com' },
    });
  });

  it('leaves the token where earlier versions look for one', async () => {
    serve();

    await login();

    expect(readConfig().profiles['staging']).toMatchObject({ refreshToken: SECRET });
  });

  it('says until when the sign-in lasts and what ends it', async () => {
    serve();

    await login();

    expect(out).toContain(
      `Signed in until 2030-04-01 12:00 UTC with the personal access token "${NAME}". ` +
        '"seatmap logout --profile staging" revokes it.',
    );
    expect(out + err).not.toContain(SECRET);
  });

  it('reports the token without its secret in JSON mode', async () => {
    serve();

    await login('--json');

    expect(JSON.parse(out)).toEqual({
      profile: 'staging',
      baseUrl: STAGING,
      user: { id: 1, email: 'user@example.com' },
      currentProfile: 'staging',
      personalToken: { id: 31, name: NAME, expiresAt: ISSUED.expiresAt },
    });
    expect(out + err).not.toContain(SECRET);
  });

  it('asks for the lifetime given with --token-days', async () => {
    const sent = serve();

    await login('--token-days', '30');

    expect(sent[1]?.body).toEqual({ name: NAME, expiresInDays: 30 });
  });

  it('stores an ordinary session with --no-token', async () => {
    const sent = serve();

    await login('--no-token');

    expect(paths(sent)).toEqual(['/api/auth/login']);
    expect(getProfile('staging')).toMatchObject(ORDINARY_SESSION);
    expect(getProfile('staging')).not.toHaveProperty('personalToken');
    expect(out).toBe(`ok Logged in to ${STAGING} as user@example.com (profile "staging")\n`);
  });

  it.each([
    [['--token-days', '0'], /--token-days expects a whole number of days/],
    [['--token-days', '1.5'], /--token-days expects a whole number of days/],
    [['--token-days', 'month'], /--token-days expects a number/],
    [['--token-days', ''], /--token-days expects a whole number of days/],
    [['--no-token', '--token-days', '30'], /--no-token and --token-days cannot be combined/],
  ])('refuses %j before it asks the instance anything', async (flags, reason) => {
    const sent = serve();

    const attempt = login(...flags);

    await expect(attempt).rejects.toBeInstanceOf(UsageError);
    await expect(attempt).rejects.toThrow(reason);
    expect(sent).toEqual([]);
  });

  it('keeps an ordinary session where the instance offers no tokens', async () => {
    serve({ tokens: () => new Response('', { status: 404 }) });

    await login();

    expect(getProfile('staging')).toMatchObject(ORDINARY_SESSION);
    expect(getProfile('staging')).not.toHaveProperty('personalToken');
    expect(out).toContain('This instance does not offer personal access tokens.');
    expect(err).toBe('');
  });

  it.each([
    ['a refusal', () => reply(403, { message: 'Sign in yourself' }), 'Sign in yourself'],
    ['a problem answer', () => reply(400, { title: 'Bad', detail: 'No name' }), 'No name'],
    [
      'a gateway page',
      () => new Response('<html>\n Bad Gateway </html>', { status: 502 }),
      'HTTP 502 <html> Bad Gateway </html>',
    ],
    [
      'an answer it cannot use',
      () => reply(200, { success: true }),
      `${STAGING} answered with something other than a token`,
    ],
    [
      'a dropped connection',
      () => {
        throw new TypeError('fetch failed', { cause: new Error('socket hang up') });
      },
      `Cannot reach ${STAGING}: socket hang up`,
    ],
  ])('keeps an ordinary session after %s', async (_, tokens, reason) => {
    serve({ tokens });

    await login();

    expect(getProfile('staging')).toMatchObject({ refreshToken: 'password-refresh' });
    expect(getProfile('staging')).not.toHaveProperty('personalToken');
    expect(err).toContain(`Signed in without a personal access token: ${reason}\n`);
  });

  describe.each([
    ['a gateway page', () => new Response('Bad Gateway', { status: 502 })],
    ['an answer it cannot use', () => reply(200, { success: true })],
  ])('after %s, which leaves open whether there is a new token', (_, tokens) => {
    const POINTER =
      'The instance may hold a new token all the same. "seatmap tokens --profile staging" lists them.\n';

    it('points to the list of tokens', async () => {
      serve({ tokens });

      await login();

      expect(err).toContain(POINTER);
    });

    it('points to it when the profile cannot be stored either', async () => {
      serve({ tokens });
      refuseToStore();

      await expect(login()).rejects.toThrow('EISDIR');

      expect(err).toMatch(/^warning Creating a personal access token failed: /);
      expect(err).toContain(POINTER);
    });
  });

  it('leaves no doubt after a refusal', async () => {
    serve({ tokens: () => reply(403, { message: 'Sign in yourself' }) });

    await login();

    expect(err).not.toContain('may hold a new token');
  });

  it('gives the token back when the profile cannot be stored', async () => {
    const sent = serve();
    refuseToStore();

    await expect(login()).rejects.toThrow('EISDIR');

    expect(sent.at(-1)).toEqual({
      url: `${STAGING}/api/auth/logout`,
      body: { refreshToken: SECRET },
    });
    expect(err).toBe('');
  });

  it('names a token that it could neither store nor give back', async () => {
    serve({ logout: () => reply(500, { message: 'Internal server error' }) });
    refuseToStore();

    await expect(login()).rejects.toThrow('EISDIR');

    expect(err).toContain(
      `The personal access token created for this sign-in, 31 "${NAME}", was not revoked: Internal server error\n`,
    );
    expect(err).not.toContain(SECRET);
  });

  it('points to the list of tokens when the account has too many', async () => {
    serve({ tokens: () => reply(409, { message: 'This account has too many tokens.' }) });

    await login();

    expect(err).toContain(
      'This account has too many tokens. "seatmap tokens --profile staging" lists them.',
    );
    expect(getProfile('staging')).toMatchObject({ refreshToken: 'password-refresh' });
  });

  it('keeps JSON output apart from the warning', async () => {
    serve({ tokens: () => reply(409, { message: 'This account has too many tokens.' }) });

    await login('--json');

    expect(JSON.parse(out)).toMatchObject({ profile: 'staging', personalToken: null });
    expect(err).toContain('This account has too many tokens.');
  });

  it('stores nothing when the instance does not allow the requested lifetime', async () => {
    saveProfile('staging', EARLIER);
    const sent = serve({
      tokens: () => reply(400, { message: 'A token can be valid for 1 to 90 days' }),
    });

    const attempt = login('--token-days', '400');

    await expect(attempt).rejects.toBeInstanceOf(UsageError);
    await expect(attempt).rejects.toThrow('A token can be valid for 1 to 90 days');
    expect(getProfile('staging')).toEqual(EARLIER);
    expect(paths(sent)).toEqual(['/api/auth/login', '/api/auth/tokens']);
  });

  describe('over a profile that holds a personal access token', () => {
    const signOuts = (sent: Sent[]): Sent[] =>
      sent.filter(({ url }) => url.endsWith('/api/auth/logout'));

    it('revokes the earlier token once the new one is stored', async () => {
      saveProfile('staging', EARLIER);
      let storedAtSignOut: Profile | undefined;
      const sent = serve({
        logout: () => {
          storedAtSignOut = getProfile('staging');
          return reply(200);
        },
      });

      await login();

      expect(signOuts(sent)).toEqual([
        { url: `${STAGING}/api/auth/logout`, body: { refreshToken: EARLIER_SECRET } },
      ]);
      expect(storedAtSignOut?.personalToken?.id).toBe(31);
      expect(err).toBe('');
    });

    it('revokes it at the instance that issued it', async () => {
      saveProfile('staging', { ...EARLIER, baseUrl: OTHER });
      const sent = serve();

      await login();

      expect(signOuts(sent)).toEqual([
        { url: `${OTHER}/api/auth/logout`, body: { refreshToken: EARLIER_SECRET } },
      ]);
    });

    it('revokes it when an ordinary session takes its place', async () => {
      saveProfile('staging', EARLIER);
      const sent = serve();

      await login('--no-token');

      expect(signOuts(sent)).toHaveLength(1);
      expect(getProfile('staging')).not.toHaveProperty('personalToken');
    });

    describe('while the account has too many tokens', () => {
      const tooMany = (): Response => reply(409, { message: 'This account has too many tokens.' });

      it('revokes it first, which makes room for the new one', async () => {
        saveProfile('staging', EARLIER);
        const answers = [tooMany(), reply(200, ISSUED)];
        const sent = serve({ tokens: () => answers.shift() ?? tooMany() });

        await login();

        expect(paths(sent)).toEqual([
          '/api/auth/login',
          '/api/auth/tokens',
          '/api/auth/logout',
          '/api/auth/tokens',
          '/api/auth/refresh',
        ]);
        expect(signOuts(sent)).toEqual([
          { url: `${STAGING}/api/auth/logout`, body: { refreshToken: EARLIER_SECRET } },
        ]);
        expect(getProfile('staging')?.personalToken?.id).toBe(31);
        expect(err).toBe('');
      });

      it('never leaves the profile with a token that it has revoked', async () => {
        saveProfile('staging', EARLIER);
        let storedAtSignOut: Profile | undefined;
        serve({
          tokens: tooMany,
          logout: () => {
            storedAtSignOut = getProfile('staging');
            return reply(200);
          },
        });

        await login();

        expect(storedAtSignOut).toMatchObject(ORDINARY_SESSION);
        expect(storedAtSignOut).not.toHaveProperty('personalToken');
      });

      it('leaves an ordinary session alone', async () => {
        saveProfile('staging', { baseUrl: STAGING, token: 'access', refreshToken: 'ordinary' });
        const sent = serve({ tokens: tooMany });

        await login();

        expect(signOuts(sent)).toEqual([]);
      });

      it('revokes nothing when the profile cannot be stored', async () => {
        saveProfile('staging', EARLIER);
        const sent = serve({ tokens: tooMany });
        refuseToStore();

        await expect(login()).rejects.toThrow('EISDIR');

        expect(signOuts(sent)).toEqual([]);
        expect(getProfile('staging')).toEqual(EARLIER);
      });

      it('keeps the ordinary session when the new token cannot be stored', async () => {
        saveProfile('staging', EARLIER);
        const sent = serve({
          tokens: () => (signOuts(sent).length === 0 ? tooMany() : reply(200, ISSUED)),
          refresh: () => {
            refuseToStore();
            return ROUTES.refresh({ url: '', body: {} });
          },
        });

        await expect(login()).rejects.toThrow('EISDIR');

        expect(signOuts(sent).map(({ body }) => body)).toEqual([
          { refreshToken: EARLIER_SECRET },
          { refreshToken: SECRET },
        ]);
        expect(getProfile('staging')).toMatchObject({ refreshToken: 'password-refresh' });
        expect(getProfile('staging')).not.toHaveProperty('personalToken');
      });

      it('settles for an ordinary session when there is no room even then', async () => {
        saveProfile('staging', EARLIER);
        const sent = serve({ tokens: tooMany });

        await login();

        expect(paths(sent)).toEqual([
          '/api/auth/login',
          '/api/auth/tokens',
          '/api/auth/logout',
          '/api/auth/tokens',
        ]);
        expect(getProfile('staging')).toMatchObject({ refreshToken: 'password-refresh' });
        expect(getProfile('staging')?.personalToken).toBeUndefined();
        expect(err).toContain('This account has too many tokens.');
      });

      it('names it when it could not be revoked', async () => {
        saveProfile('staging', EARLIER);
        const sent = serve({ tokens: tooMany, logout: () => reply(500, { message: 'No' }) });

        await login();

        expect(paths(sent)).toEqual(['/api/auth/login', '/api/auth/tokens', '/api/auth/logout']);
        expect(err).toContain('12 "earlier token", was not revoked: No\n');
      });

      it('names it also when the store fails after that', async () => {
        saveProfile('staging', EARLIER);
        const logout = (): Response => {
          refuseToStore();
          return reply(500, { message: 'No' });
        };
        serve({ tokens: tooMany, logout });

        await expect(login()).rejects.toThrow('EISDIR');

        expect(err).toContain('12 "earlier token", was not revoked: No\n');
      });

      it('revokes a token of another instance last, because it takes no place here', async () => {
        saveProfile('staging', { ...EARLIER, baseUrl: OTHER });
        const sent = serve({ tokens: tooMany });

        await login();

        expect(sent.map(({ url }) => url)).toEqual([
          `${STAGING}/api/auth/login`,
          `${STAGING}/api/auth/tokens`,
          `${OTHER}/api/auth/logout`,
        ]);
      });
    });

    it('says which token stays valid when it could not be revoked', async () => {
      saveProfile('staging', EARLIER);
      serve({ logout: () => reply(500, { message: 'Internal server error' }) });

      await login();

      expect(getProfile('staging')?.personalToken?.id).toBe(31);
      expect(err).toContain(
        'The personal access token this profile held before, 12 "earlier token", was not revoked: Internal server error\n' +
          `It stays valid on ${STAGING} until 2030-02-01 12:00 UTC.`,
      );
      expect(err).not.toContain(EARLIER_SECRET);
    });

    it('does not trust the clock of the computer with a token that seems to have expired', async () => {
      const expired = { id: 12, name: 'old', expiresAt: '2029-12-01T12:00:00Z', secret: 'old' };
      saveProfile('staging', { ...EARLIER, personalToken: expired });
      const sent = serve();

      await login();

      expect(signOuts(sent)).toEqual([
        { url: `${STAGING}/api/auth/logout`, body: { refreshToken: 'old' } },
      ]);
    });

    it('warns about such a token too when it could not be revoked', async () => {
      const expired = { id: 12, name: 'old', expiresAt: '2029-12-01T12:00:00Z', secret: 'old' };
      saveProfile('staging', { ...EARLIER, personalToken: expired });
      serve({ logout: () => reply(500, { message: 'Internal server error' }) });

      await login();

      expect(err).toContain(
        '12 "old", was not revoked: Internal server error\n' +
          `It stays valid on ${STAGING} until 2029-12-01 12:00 UTC.`,
      );
    });

    it('leaves an ordinary session alone, whose sign-out would end the browser sessions', async () => {
      saveProfile('staging', { baseUrl: STAGING, token: 'access', refreshToken: 'ordinary' });
      const sent = serve();

      await login();

      expect(signOuts(sent)).toEqual([]);
    });
  });
});
