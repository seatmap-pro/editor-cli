import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CliError, EXIT_FAILURE } from '../cli/errors.js';
import { configureOutput } from '../cli/output.js';
import { getProfile, saveProfile } from '../config/profiles.js';
import type { Profile } from '../config/profiles.js';
import { logoutCommand, whoamiCommand } from './auth.js';

const STAGING = 'https://editor.staging.example.com';
const SECRET = 'personal-secret';
const HOLDING: Profile = {
  baseUrl: STAGING,
  token: 'access',
  refreshToken: SECRET,
  personalToken: {
    id: 12,
    name: 'laptop',
    expiresAt: '2030-02-01T12:00:00Z',
    secret: SECRET,
  },
  user: { id: 1, email: 'user@example.com' },
};

const reply = (status: number, body: object = {}): Response =>
  new Response(JSON.stringify(body), { status });

interface Sent {
  url: string;
  body: Record<string, unknown>;
}

function serve(answer: () => Response = () => reply(200, { success: true })): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body?: string } = {}) => {
      sent.push({ url, body: JSON.parse(init.body ?? '{}') as Record<string, unknown> });
      return answer();
    }),
  );
  return sent;
}

let dir: string;
let out: string;
let err: string;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2030, 0, 1, 12, 0, 0), toFake: ['Date'] });
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-held-token-'));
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

describe('logout', () => {
  it('revokes the token and removes the profile', async () => {
    saveProfile('staging', HOLDING);
    const sent = serve();

    await logoutCommand(['--profile', 'staging']);

    expect(sent).toEqual([{ url: `${STAGING}/api/auth/logout`, body: { refreshToken: SECRET } }]);
    expect(getProfile('staging')).toBeUndefined();
    expect(out).toBe('ok Revoked the personal access token and removed profile "staging"\n');
  });

  it('revokes the token even after an earlier version wrote its session into the profile', async () => {
    saveProfile('staging', { ...HOLDING, refreshToken: 'ordinary' });
    const sent = serve();

    await logoutCommand(['--profile', 'staging']);

    expect(sent.map(({ body }) => body)).toEqual([{ refreshToken: SECRET }]);
  });

  it('keeps the profile when the token could not be revoked', async () => {
    saveProfile('staging', HOLDING);
    serve(() => new Response('<html>Bad Gateway</html>', { status: 502 }));

    const error: unknown = await logoutCommand(['--profile', 'staging']).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(CliError);
    expect(error).toMatchObject({
      exitCode: EXIT_FAILURE,
      message:
        'The personal access token of profile "staging" was not revoked: HTTP 502 <html>Bad Gateway</html>',
      hint:
        'The profile was kept, because it holds the only copy of the token, valid until 2030-02-01 12:00 UTC. ' +
        'Try again later, or pass --force to remove the profile and leave the token as it is.',
    });
    expect(getProfile('staging')).toEqual(HOLDING);
  });

  it('removes the profile anyway with --force and says what stays valid', async () => {
    saveProfile('staging', HOLDING);
    serve(() => reply(500, { message: 'Internal server error' }));

    await logoutCommand(['--profile', 'staging', '--force']);

    expect(getProfile('staging')).toBeUndefined();
    expect(out).toBe('ok Removed profile "staging"\n');
    expect(err).toContain('Token 12 "laptop" stays valid until 2030-02-01 12:00 UTC.');
  });

  it('does not trust the clock of the computer with a token that seems to have expired', async () => {
    const expired = { id: 12, name: 'old', expiresAt: '2029-12-01T12:00:00Z', secret: 'old' };
    saveProfile('staging', { ...HOLDING, personalToken: expired });
    serve(() => reply(503));

    await expect(logoutCommand(['--profile', 'staging'])).rejects.toThrow('was not revoked');

    expect(getProfile('staging')?.personalToken).toEqual(expired);
    expect(out).toBe('');
  });
});

describe('whoami', () => {
  it('names the token and until when it is valid', async () => {
    saveProfile('staging', HOLDING);
    serve();

    await whoamiCommand(['--profile', 'staging']);

    expect(out).toContain(
      'Signed in   until 2030-02-01 12:00 UTC with personal access token 12 "laptop"',
    );
    expect(out + err).not.toContain(SECRET);
  });

  it('reports the token without its secret in JSON mode', async () => {
    saveProfile('staging', HOLDING);
    serve();

    await whoamiCommand(['--profile', 'staging', '--json']);

    expect(JSON.parse(out)).toMatchObject({
      sessionExpiresAt: '2030-02-01T12:00:00.000Z',
      personalToken: { id: 12, name: 'laptop', expiresAt: '2030-02-01T12:00:00Z' },
    });
    expect(out + err).not.toContain(SECRET);
  });
});
