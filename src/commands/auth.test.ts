import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigFile, Profile } from '../config/profiles.js';
import { loginCommand, logoutCommand, whoamiCommand } from './auth.js';

const STAGING = 'https://editor.staging.example.com';
const LIVE = 'https://editor.live.example.com';
const SIGNED_IN: Profile = { baseUrl: STAGING, token: 'earlier', refreshToken: 'earlier' };

let dir: string;
let printed: string[];

function storePath(): string {
  return join(dir, 'cli.json');
}

function store(): ConfigFile {
  return JSON.parse(readFileSync(storePath(), 'utf8')) as ConfigFile;
}

function seed(config: ConfigFile): void {
  writeFileSync(storePath(), JSON.stringify(config));
}

async function login(profile: string, url: string, ...extra: string[]): Promise<void> {
  await loginCommand([
    '--profile',
    profile,
    '--url',
    url,
    '--email',
    'user@example.com',
    '--password',
    'secret',
    ...extra,
  ]);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-auth-'));
  process.env.SEATMAP_CLI_CONFIG = storePath();
  process.env.SEATMAP_CLI_PRODUCTION_HOSTS = 'editor.live.example.com';
  delete process.env.SEATMAP_PROFILE;
  delete process.env.SEATMAP_API_URL;
  delete process.env.SEATMAP_TOKEN;
  printed = [];
  const capture = (chunk: string | Uint8Array): boolean => {
    printed.push(String(chunk));
    return true;
  };
  vi.spyOn(process.stdout, 'write').mockImplementation(capture);
  vi.spyOn(process.stderr, 'write').mockImplementation(capture);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.endsWith('/api/auth/tokens')
        ? new Response('', { status: 404 })
        : new Response(
            JSON.stringify({
              success: true,
              token: 'access',
              refreshToken: 'refresh',
              user: { id: 1, email: 'user@example.com' },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
    ),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.SEATMAP_CLI_CONFIG;
  delete process.env.SEATMAP_CLI_PRODUCTION_HOSTS;
  delete process.env.SEATMAP_TOKEN;
  rmSync(dir, { recursive: true, force: true });
});

interface Sent {
  url: string;
  body: unknown;
}

function recordRequests(): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body?: string } = {}) => {
      sent.push({ url, body: JSON.parse(init.body ?? 'null') });
      return new Response('', { status: 200 });
    }),
  );
  return sent;
}

describe('logout', () => {
  const ENDED = [{ url: `${STAGING}/api/auth/logout`, body: { refreshToken: 'earlier' } }];

  it('ends the stored session and removes the profile', async () => {
    seed({ current: 'staging', profiles: { staging: SIGNED_IN } });
    const sent = recordRequests();

    await logoutCommand([]);

    expect(sent).toEqual(ENDED);
    expect(store().profiles).toEqual({});
  });

  it('ends it at its own instance when another one is named', async () => {
    seed({ current: 'staging', profiles: { staging: SIGNED_IN } });
    const sent = recordRequests();

    await logoutCommand(['--url', LIVE]);

    expect(sent).toEqual(ENDED);
    expect(store().profiles).toEqual({});
  });

  it('ends it when a token comes from the environment', async () => {
    seed({ current: 'staging', profiles: { staging: SIGNED_IN } });
    process.env.SEATMAP_TOKEN = 'from-environment';
    const sent = recordRequests();

    await logoutCommand([]);

    expect(sent).toEqual(ENDED);
    expect(store().profiles).toEqual({});
  });

  it('removes the profile of an ordinary session that could not be ended', async () => {
    seed({ current: 'staging', profiles: { staging: SIGNED_IN } });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    await logoutCommand([]);

    expect(store().profiles).toEqual({});
    expect(printed.join('')).toBe('ok Removed profile "staging"\n');
  });

  it('sends nothing for a profile that is not stored', async () => {
    const sent = recordRequests();

    await logoutCommand(['--profile', 'missing']);

    expect(sent).toEqual([]);
    expect(printed.join('')).toContain('No stored profile named "missing"');
  });
});

describe('whoami', () => {
  function refreshTokenUntil(expiresAt: string): string {
    const encode = (value: object): string =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${encode({ alg: 'HS256' })}.${encode({ exp: Date.parse(expiresAt) / 1000 })}.signature`;
  }

  it('says until when an ordinary session lasts', async () => {
    const refreshToken = refreshTokenUntil('2030-01-02T03:04:05Z');
    seed({ current: 'staging', profiles: { staging: { ...SIGNED_IN, refreshToken } } });

    await whoamiCommand([]);

    expect(printed.join('')).toContain('Signed in   until 2030-01-02 03:04 UTC, extended by use');
  });

  it('gives the same in JSON mode', async () => {
    const refreshToken = refreshTokenUntil('2030-01-02T03:04:05Z');
    seed({ current: 'staging', profiles: { staging: { ...SIGNED_IN, refreshToken } } });

    await whoamiCommand(['--json']);

    expect(JSON.parse(printed.join(''))).toMatchObject({
      profile: 'staging',
      sessionExpiresAt: '2030-01-02T03:04:05.000Z',
      personalToken: null,
    });
  });

  it('does not guess when the end of the session cannot be read', async () => {
    seed({ current: 'staging', profiles: { staging: SIGNED_IN } });

    await whoamiCommand([]);

    expect(printed.join('')).not.toContain('Signed in');
  });

  it('names a token that comes from the environment', async () => {
    seed({ current: 'staging', profiles: { staging: SIGNED_IN } });
    process.env.SEATMAP_TOKEN = 'from-environment';

    await whoamiCommand([]);

    expect(printed.join('')).toContain('Signed in   with the token in SEATMAP_TOKEN');
    expect(printed.join('')).not.toContain('from-environment');
  });
});

describe('login', () => {
  it('drops the organization of the instance the profile pointed at before', async () => {
    seed({ current: 'staging', profiles: { staging: { ...SIGNED_IN, orgId: 4 } } });

    await login('staging', 'https://editor.other.example.com');

    expect(store().profiles['staging']).not.toHaveProperty('orgId');
  });

  it('stores the session under the named profile', async () => {
    await login('staging', STAGING);

    expect(store().profiles['staging']).toMatchObject({
      baseUrl: STAGING,
      token: 'access',
      refreshToken: 'refresh',
      user: { email: 'user@example.com' },
    });
  });

  it('stores the organization given with --org', async () => {
    await login('stage', STAGING, '--org', '5');

    expect(store().profiles['stage']?.orgId).toBe(5);
  });

  it('makes the first profile the current one', async () => {
    await login('staging', STAGING);

    expect(store().current).toBe('staging');
  });

  it('switches the current profile on a sign-in to another instance', async () => {
    seed({ current: 'local', profiles: { local: { baseUrl: 'http://localhost:8080' } } });

    await login('staging', STAGING);

    expect(store().current).toBe('staging');
  });

  describe('to a production host', () => {
    it('leaves another current profile in place', async () => {
      seed({ current: 'staging', profiles: { staging: SIGNED_IN } });

      await login('live', LIVE);

      expect(store().current).toBe('staging');
      expect(store().profiles['live']).toMatchObject({ baseUrl: LIVE, token: 'access' });
      expect(store().profiles['staging']).toEqual(SIGNED_IN);
    });

    it('says which profile is still current and how to switch', async () => {
      seed({ current: 'staging', profiles: { staging: SIGNED_IN } });

      await login('live', LIVE);

      const text = printed.join('');
      expect(text).toContain('The current profile is still "staging"');
      expect(text).toContain('seatmap profiles use live');
    });

    it('reports the current profile in JSON mode', async () => {
      seed({ current: 'staging', profiles: { staging: SIGNED_IN } });

      await login('live', LIVE, '--json');

      expect(JSON.parse(printed.join(''))).toMatchObject({
        profile: 'live',
        baseUrl: LIVE,
        currentProfile: 'staging',
      });
    });

    it('leaves a default profile in place when no current profile is recorded', async () => {
      seed({ profiles: { default: SIGNED_IN } });

      await login('live', LIVE);

      expect(store().current).toBeUndefined();
      expect(store().profiles['live']).toMatchObject({ baseUrl: LIVE });
    });

    it('becomes current when it is the only profile', async () => {
      await login('live', LIVE);

      expect(store().current).toBe('live');
      expect(printed.join('')).not.toContain('still');
    });

    it('stays current when it is signed in to again', async () => {
      seed({ current: 'live', profiles: { live: { baseUrl: LIVE }, staging: SIGNED_IN } });

      await login('live', LIVE);

      expect(store().current).toBe('live');
    });

    it('becomes current when the recorded profile no longer exists', async () => {
      seed({ current: 'removed', profiles: {} });

      await login('live', LIVE);

      expect(store().current).toBe('live');
    });
  });
});
