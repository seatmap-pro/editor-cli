import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { confirm } from '../cli/confirm.js';
import { ApiError, AuthError, CliError, RefusedError, UsageError } from '../cli/errors.js';
import { configureOutput } from '../cli/output.js';
import { saveProfile } from '../config/profiles.js';
import { tokensCommand } from './tokens.js';

vi.mock('../cli/confirm.js', () => ({ confirm: vi.fn() }));

const STAGING = 'https://editor.staging.example.com';
const LIVE = 'https://editor.live.example.com';
const ACTIVE = [
  {
    id: 31,
    name: 'laptop',
    createdAt: '2030-01-01T12:00:00Z',
    expiresAt: '2030-04-01T12:00:00Z',
    lastUsedAt: '2030-01-02T08:30:00Z',
  },
  {
    id: 12,
    name: 'old desktop',
    createdAt: '2029-12-01T12:00:00Z',
    expiresAt: '2030-03-01T12:00:00Z',
    lastUsedAt: null,
  },
];

let dir: string;
let out: string;
let requests: string[];

function serve(active: object[] | Response = ACTIVE): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { method?: string } = {}) => {
      requests.push(`${init.method ?? 'GET'} ${url}`);
      if (init.method === 'DELETE') return new Response(null, { status: 204 });
      return active instanceof Response ? active : new Response(JSON.stringify(active));
    }),
  );
}

function signIn(profile: string, baseUrl: string): void {
  saveProfile(profile, {
    baseUrl,
    token: 'access',
    refreshToken: 'personal-secret',
    personalToken: {
      id: 31,
      name: 'laptop',
      expiresAt: '2030-04-01T12:00:00Z',
      secret: 'personal-secret',
    },
    orgId: 7,
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-tokens-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
  process.env.SEATMAP_CLI_PRODUCTION_HOSTS = 'editor.live.example.com';
  for (const name of ['SEATMAP_PROFILE', 'SEATMAP_API_URL', 'SEATMAP_TOKEN']) {
    delete process.env[name];
  }
  vi.mocked(confirm).mockReset().mockResolvedValue(undefined);
  out = '';
  requests = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  signIn('staging', STAGING);
  serve();
});

afterEach(() => {
  configureOutput({ json: false, verbose: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.SEATMAP_CLI_CONFIG;
  delete process.env.SEATMAP_CLI_PRODUCTION_HOSTS;
  rmSync(dir, { recursive: true, force: true });
});

describe('seatmap tokens', () => {
  it.each([[[]], [['list']]])('lists the tokens of the account for %j', async (argv) => {
    await tokensCommand(argv);

    expect(requests).toEqual([`GET ${STAGING}/api/auth/tokens`]);
    expect(out.split('\n')).toEqual([
      '   ID  NAME         CREATED               EXPIRES               LAST USED',
      '*  31  laptop       2030-01-01 12:00 UTC  2030-04-01 12:00 UTC  2030-01-02 08:30 UTC',
      '   12  old desktop  2029-12-01 12:00 UTC  2030-03-01 12:00 UTC  never',
      '',
    ]);
  });

  it('prints the known fields in JSON mode and nothing else', async () => {
    serve([{ ...ACTIVE[0], token: 'must-not-appear' }, ACTIVE[1] as object]);

    await tokensCommand(['--json']);

    expect(JSON.parse(out)).toEqual([
      { ...ACTIVE[0], heldByProfile: true },
      { ...ACTIVE[1], heldByProfile: false },
    ]);
  });

  it('marks no token for an ordinary session', async () => {
    saveProfile('staging', { baseUrl: STAGING, token: 'access', refreshToken: 'ordinary' });

    await tokensCommand([]);

    expect(out).not.toContain('*');
  });

  it('says when the instance offers none', async () => {
    serve(new Response('', { status: 404 }));

    const attempt = tokensCommand([]);

    await expect(attempt).rejects.toBeInstanceOf(CliError);
    await expect(attempt).rejects.toThrow(`${STAGING} does not offer personal access tokens.`);
  });

  it('asks for a sign-in first', async () => {
    await expect(tokensCommand(['--profile', 'missing'])).rejects.toBeInstanceOf(AuthError);
    expect(requests).toEqual([]);
  });

  it('refuses a subcommand it does not know', async () => {
    const attempt = tokensCommand(['create']);

    await expect(attempt).rejects.toBeInstanceOf(UsageError);
    await expect(attempt).rejects.toMatchObject({ hint: 'Available: list, revoke <tokenId...>' });
    expect(requests).toEqual([]);
  });
});

describe('seatmap tokens revoke', () => {
  it('asks before it revokes the tokens', async () => {
    await tokensCommand(['revoke', '12']);

    expect(confirm).toHaveBeenCalledWith({
      question:
        `Revoke these personal access tokens on ${STAGING}? ` +
        'Whatever signs in with them is signed out.\n  12 "old desktop"',
      assumeYes: false,
    });
    expect(requests).toEqual([
      `GET ${STAGING}/api/auth/tokens`,
      `DELETE ${STAGING}/api/auth/tokens/12`,
    ]);
    expect(out).toBe('ok Revoked personal access token 12 "old desktop"\n');
  });

  it('revokes nothing when the question is declined', async () => {
    vi.mocked(confirm).mockRejectedValueOnce(new RefusedError('Aborted by user.'));

    await expect(tokensCommand(['revoke', '12'])).rejects.toThrow('Aborted by user.');

    expect(requests).toEqual([`GET ${STAGING}/api/auth/tokens`]);
  });

  it('passes --yes on', async () => {
    await tokensCommand(['revoke', '12', '--yes']);

    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ assumeYes: true }));
  });

  it('leaves the token it works with to the end and says how to sign in again', async () => {
    await tokensCommand(['revoke', '31', '12', '31']);

    expect(requests.slice(1)).toEqual([
      `DELETE ${STAGING}/api/auth/tokens/12`,
      `DELETE ${STAGING}/api/auth/tokens/31`,
    ]);
    expect(out).toContain(`Sign in again with: seatmap login --profile staging --url ${STAGING}\n`);
  });

  it('reports the revoked tokens in JSON mode', async () => {
    await tokensCommand(['revoke', '31', '12', '--yes', '--json']);

    expect(JSON.parse(out)).toEqual([
      { id: 12, revoked: true },
      { id: 31, revoked: true },
    ]);
  });

  it('says in JSON mode which tokens it revoked before it failed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { method?: string } = {}) => {
        if (init.method !== 'DELETE') return new Response(JSON.stringify(ACTIVE));
        return new Response(null, { status: url.endsWith('/12') ? 204 : 500 });
      }),
    );

    await expect(tokensCommand(['revoke', '31', '12', '--yes', '--json'])).rejects.toBeInstanceOf(
      ApiError,
    );

    expect(JSON.parse(out)).toEqual([
      { id: 12, revoked: true },
      { id: 31, revoked: false },
    ]);
  });

  describe('when the instance does not know a token any more', () => {
    function serveUnknown(id: number, activeAfterwards: object[] | Response): void {
      let listed = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: { method?: string } = {}) => {
          requests.push(`${init.method ?? 'GET'} ${url}`);
          if (init.method === 'DELETE') {
            return new Response(null, { status: url.endsWith(`/${id}`) ? 404 : 204 });
          }
          listed += 1;
          if (listed === 1) return new Response(JSON.stringify(ACTIVE));
          return activeAfterwards instanceof Response
            ? activeAfterwards
            : new Response(JSON.stringify(activeAfterwards));
        }),
      );
    }

    it('goes on with the others once the list confirms that it has ended', async () => {
      serveUnknown(12, [ACTIVE[0] as object]);

      await tokensCommand(['revoke', '12', '31', '--yes']);

      expect(requests).toEqual([
        `GET ${STAGING}/api/auth/tokens`,
        `DELETE ${STAGING}/api/auth/tokens/12`,
        `GET ${STAGING}/api/auth/tokens`,
        `DELETE ${STAGING}/api/auth/tokens/31`,
      ]);
      expect(out).toContain('ok Personal access token 12 "old desktop" had already ended\n');
      expect(out).toContain('ok Revoked personal access token 31 "laptop"\n');
      expect(out).not.toContain('Revoked personal access token 12');
    });

    it('reports a failure while the list still holds it', async () => {
      serveUnknown(12, ACTIVE);

      await expect(tokensCommand(['revoke', '12', '--yes'])).rejects.toMatchObject({
        status: 404,
      });

      expect(out).toBe('');
    });

    it('does not take the list of another address for a confirmation', async () => {
      serveUnknown(12, new Response(null, { status: 307, headers: { location: LIVE } }));

      await expect(tokensCommand(['revoke', '12', '--yes'])).rejects.toThrow(
        `${STAGING} redirects to ${LIVE}.`,
      );

      expect(out).toBe('');
    });

    it('reports a failure when the instance stopped offering tokens', async () => {
      serveUnknown(12, new Response('', { status: 404 }));

      await expect(tokensCommand(['revoke', '12', '--yes'])).rejects.toThrow(
        `${STAGING} does not offer personal access tokens.`,
      );

      expect(out).toBe('');
    });
  });

  it('changes nothing when one of the tokens is not active', async () => {
    const attempt = tokensCommand(['revoke', '12', '99']);

    await expect(attempt).rejects.toThrow('This account has no active personal access token 99.');
    await expect(attempt).rejects.toMatchObject({
      hint: 'List the active ones with: seatmap tokens --profile staging',
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(requests).toEqual([`GET ${STAGING}/api/auth/tokens`]);
  });

  it.each([
    [[], /At least one <tokenId> is required/],
    [['laptop'], /<tokenId> expects an integer/],
  ])('refuses %j before it asks the instance anything', async (ids, reason) => {
    const attempt = tokensCommand(['revoke', ...ids]);

    await expect(attempt).rejects.toBeInstanceOf(UsageError);
    await expect(attempt).rejects.toThrow(reason);
    expect(requests).toEqual([]);
  });

  it('needs --force on a production host', async () => {
    signIn('live', LIVE);

    await expect(tokensCommand(['revoke', '12'])).rejects.toBeInstanceOf(RefusedError);
    expect(requests).toEqual([]);

    await tokensCommand(['revoke', '12', '--force']);
    expect(requests).toContain(`DELETE ${LIVE}/api/auth/tokens/12`);
  });
});
