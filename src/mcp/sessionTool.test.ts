import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiClient } from '../api/client.js';
import { AuthError, CliError } from '../cli/errors.js';
import { saveProfile } from '../config/profiles.js';
import type { PersonalTokenDetails } from '../config/profiles.js';
import { fixedSlot, storedSlot } from './sessions.js';
import type { McpSession, ProfileSlot } from './sessions.js';
import { TOOLS, listedInputSchema } from './tools.js';
import type { SessionContext, ToolDefinition } from './tools.js';

interface ClientCall {
  method: string;
  path: string;
}

interface StubOptions {
  signedIn?: boolean;
  refreshToken?: string;
  personalToken?: PersonalTokenDetails;
  currentUser?: () => Promise<unknown>;
}

function stubClient(calls: ClientCall[], options: StubOptions = {}): ApiClient {
  return {
    hasSession: () => options.signedIn ?? true,
    sessionExpiresAt: () =>
      options.personalToken === undefined
        ? Date.UTC(2030, 0, 2, 3, 4, 5)
        : Date.parse(options.personalToken.expiresAt),
    freshestRefreshToken: () => options.refreshToken ?? 'refresh',
    personalToken: () => options.personalToken,
    currentUser:
      options.currentUser ??
      (async () => {
        calls.push({ method: 'GET', path: '/api/auth/user/' });
        return { success: true, user: { email: 'ops@example.test' } };
      }),
  } as unknown as ApiClient;
}

function sessionFor(profileName: string, baseUrl: string, client: ApiClient): McpSession {
  return {
    client,
    target: { profileName, baseUrl, token: 'token', refreshToken: undefined, orgId: 4 },
  };
}

function serving(slots: readonly ProfileSlot[], keepAlive = true): SessionContext {
  return {
    ...sessionFor('unused', 'http://localhost:1', stubClient([])),
    slots,
    allowWrite: false,
    keepAlive,
    root: process.cwd(),
  };
}

function contextFor(baseUrl: string, client = stubClient([])): SessionContext {
  return serving([fixedSlot(sessionFor('test', baseUrl, client))], false);
}

function tool(name: string): ToolDefinition {
  const found = TOOLS.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-session-tool-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
  delete process.env.SEATMAP_CLI_PRODUCTION_HOSTS;
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SEATMAP_CLI_CONFIG;
  rmSync(dir, { recursive: true, force: true });
});

describe('seatmap_session', () => {
  it('reports the target, the production verdict and the write mode', async () => {
    const result = (await tool('seatmap_session').run(
      {},
      contextFor('https://editor.seatmap.pro'),
    )) as { production: boolean; writesEnabled: boolean; user: { email: string } | null };

    expect(result.production).toBe(true);
    expect(result.writesEnabled).toBe(false);
    expect(result.user).toEqual({ email: 'ops@example.test' });
  });

  it('says until when the session lasts and whether the server renews it', async () => {
    const result = await tool('seatmap_session').run({}, contextFor('http://localhost:8080'));

    expect(result).toMatchObject({
      profile: 'test',
      authenticated: true,
      signedInWith: 'session',
      sessionExpiresAt: '2030-01-02T03:04:05.000Z',
      keptAlive: false,
    });
    expect(result).not.toHaveProperty('notice');
  });

  describe('with a personal access token', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const NOW = Date.UTC(2030, 0, 10, 12, 0, 0);

    beforeEach(() => {
      vi.useFakeTimers({ now: NOW });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    function reportFor(expiresAt: number): Promise<unknown> {
      const personalToken = {
        id: 12,
        name: 'laptop',
        expiresAt: new Date(expiresAt).toISOString(),
      };
      const client = stubClient([], { personalToken });
      const slot = fixedSlot(sessionFor('stage', 'https://editor.example.test', client));
      return tool('seatmap_session').run({}, serving([slot]));
    }

    it('says until when it lasts and that the server does not renew it', async () => {
      const report = await reportFor(NOW + 8 * DAY);

      expect(report).toMatchObject({
        authenticated: true,
        signedInWith: 'personal access token',
        sessionExpiresAt: '2030-01-18T12:00:00.000Z',
        keptAlive: false,
      });
      expect(report).not.toHaveProperty('notice');
    });

    it('names the command that starts a new sign-in during the last week', async () => {
      const report = await reportFor(NOW + 7 * DAY);

      expect(report).toMatchObject({
        notice:
          'This sign-in ends at 2030-01-17 12:00 UTC. The user can start a new one in a terminal with: ' +
          'seatmap login --profile stage --url https://editor.example.test',
      });
    });

    it('has no notice for an ordinary session, which never lasts that long', async () => {
      vi.setSystemTime(Date.UTC(2030, 0, 2, 3, 0, 0));

      const report = await tool('seatmap_session').run({}, contextFor('http://localhost:8080'));

      expect(report).toMatchObject({ sessionExpiresAt: '2030-01-02T03:04:05.000Z' });
      expect(report).not.toHaveProperty('notice');
    });

    it('reads its details from the stored profile', async () => {
      saveProfile('stage', {
        baseUrl: 'https://editor.example.test',
        token: 'access',
        refreshToken: 'personal-secret',
        personalToken: {
          id: 12,
          name: 'laptop',
          expiresAt: '2030-04-10T12:00:00Z',
          secret: 'personal-secret',
        },
      });
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"success":true}')));

      const report = await tool('seatmap_session').run({}, serving([storedSlot('stage')]));

      expect(report).toMatchObject({
        signedInWith: 'personal access token',
        sessionExpiresAt: '2030-04-10T12:00:00.000Z',
        keptAlive: false,
      });
      expect(JSON.stringify(report)).not.toContain('personal-secret');
    });
  });

  it('names a token that comes from the environment', async () => {
    const pinned = new ApiClient({ baseUrl: 'http://localhost:8080', token: 'access' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"success":true}')));
    const session = sessionFor('test', 'http://localhost:8080', pinned);

    const result = await tool('seatmap_session').run(
      {},
      serving([fixedSlot({ ...session, target: { ...session.target, override: 'token' } })]),
    );

    expect(result).toMatchObject({ signedInWith: 'SEATMAP_TOKEN', sessionExpiresAt: null });
  });

  it('does not call a session kept alive when the server has nothing to renew it with', async () => {
    const pinned = new ApiClient({ baseUrl: 'http://localhost:8080', token: 'access' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"success":true}')));

    const result = await tool('seatmap_session').run(
      {},
      serving([fixedSlot(sessionFor('test', 'http://localhost:8080', pinned))]),
    );

    expect(result).toMatchObject({
      authenticated: true,
      sessionExpiresAt: null,
      keptAlive: false,
    });
  });

  it('skips the user lookup when the profile is not signed in', async () => {
    const calls: ClientCall[] = [];
    const context = contextFor('http://localhost:8080', stubClient(calls, { signedIn: false }));

    const result = await tool('seatmap_session').run({}, context);

    expect(result).toMatchObject({
      authenticated: false,
      user: null,
      signIn: 'seatmap login --profile test --url http://localhost:8080',
    });
    expect(calls).toEqual([]);
  });

  it('reports an ended session with the command that restores it', async () => {
    const client = stubClient([], {
      currentUser: async () => {
        throw new AuthError('Authentication rejected by http://localhost:8080.');
      },
    });

    const result = await tool('seatmap_session').run(
      {},
      contextFor('http://localhost:8080', client),
    );

    expect(result).toMatchObject({
      authenticated: false,
      user: null,
      problem: 'Authentication rejected by http://localhost:8080.',
      signIn: 'seatmap login --profile test --url http://localhost:8080',
    });
  });

  it('does not suggest signing the profile in to the instance that overrides its own', async () => {
    const session = sessionFor(
      'stage',
      'https://other.example.test',
      stubClient([], { signedIn: false }),
    );
    const slot = fixedSlot({ ...session, target: { ...session.target, override: 'url' } });

    const result = (await tool('seatmap_session').run({}, serving([slot]))) as { signIn: string };

    expect(result.signIn).toContain('--profile <name> --url https://other.example.test');
    expect(result.signIn).not.toContain('--profile stage');
  });

  it('reports an unreachable instance without calling the session ended', async () => {
    const client = stubClient([], {
      currentUser: async () => {
        throw new CliError('Cannot reach http://localhost:8080: connect ECONNREFUSED');
      },
    });

    const result = (await tool('seatmap_session').run(
      {},
      contextFor('http://localhost:8080', client),
    )) as Record<string, unknown>;

    expect(result['authenticated']).toBe(true);
    expect(result['problem']).toMatch(/Cannot reach/);
    expect(result['signIn']).toBeUndefined();
  });
});

describe('several profiles', () => {
  function twoSlots(): { slots: ProfileSlot[]; stageCalls: ClientCall[]; liveCalls: ClientCall[] } {
    const stageCalls: ClientCall[] = [];
    const liveCalls: ClientCall[] = [];
    return {
      stageCalls,
      liveCalls,
      slots: [
        fixedSlot(sessionFor('stage', 'https://editor.example.test', stubClient(stageCalls))),
        fixedSlot(sessionFor('live', 'https://editor.seatmap.pro', stubClient(liveCalls))),
      ],
    };
  }

  it('leaves the schema alone while one profile is served', () => {
    const { slots } = twoSlots();
    const listing = tool('seatmap_list_venues');
    expect(listedInputSchema(listing, slots.slice(0, 1))).toBe(listing.inputSchema);
  });

  it('requires a profile on a tool that talks to an editor', () => {
    const { slots } = twoSlots();
    const schema = listedInputSchema(tool('seatmap_list_schemas'), slots);

    expect(schema.required).toEqual(['profile', 'venueId']);
    expect(schema.properties['profile']?.enum).toEqual(['stage', 'live']);
    expect(schema.properties['profile']?.description).toMatch(
      /stage \(https:\/\/editor\.example\.test\), live \(https:\/\/editor\.seatmap\.pro, production\)/,
    );
    expect(schema.properties['venueId']).toBeDefined();
  });

  it('offers the profile as a filter on the session tool', () => {
    const { slots } = twoSlots();
    const schema = listedInputSchema(tool('seatmap_session'), slots);

    expect(schema.properties['profile']?.enum).toEqual(['stage', 'live']);
    expect(schema.required).toBeUndefined();
  });

  it('adds no profile to a tool that never contacts an editor', () => {
    const { slots } = twoSlots();
    const validate = tool('seatmap_validate_spec');
    expect(listedInputSchema(validate, slots)).toBe(validate.inputSchema);
  });

  it('reports every profile when the session tool is given none', async () => {
    const { slots } = twoSlots();
    const result = (await tool('seatmap_session').run({}, serving(slots))) as {
      profiles: Array<Record<string, unknown>>;
    };

    expect(result.profiles).toHaveLength(2);
    expect(result.profiles[0]).toMatchObject({
      profile: 'stage',
      baseUrl: 'https://editor.example.test',
      production: false,
      keptAlive: true,
    });
    expect(result.profiles[1]).toMatchObject({ profile: 'live', production: true });
  });

  it('reports the other profiles when one of them fails in an unexpected way', async () => {
    const { slots } = twoSlots();
    const portal = stubClient([], {
      currentUser: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    });
    const broken = fixedSlot(sessionFor('behind-portal', 'https://portal.example.test', portal));

    const report = (await tool('seatmap_session').run({}, serving([broken, ...slots]))) as {
      profiles: Array<Record<string, unknown>>;
    };

    expect(report.profiles).toHaveLength(3);
    expect(report.profiles[0]).toMatchObject({
      profile: 'behind-portal',
      user: null,
      problem: 'Unexpected token < in JSON',
    });
    expect(report.profiles[1]).toMatchObject({ profile: 'stage', authenticated: true });
    expect(report.profiles[2]).toMatchObject({ profile: 'live', authenticated: true });
  });

  it('reports the other profiles when one of them never answers', async () => {
    const { slots } = twoSlots();
    const baseUrl = 'https://silent.example.test';
    vi.stubGlobal(
      'fetch',
      (_url: string, init: { signal?: AbortSignal }) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
        }),
    );
    const client = new ApiClient({ baseUrl, token: 'access', sessionTimeoutMs: 20 });
    const silent = fixedSlot(sessionFor('silent', baseUrl, client));

    const report = (await tool('seatmap_session').run({}, serving([silent, ...slots]))) as {
      profiles: Array<Record<string, unknown>>;
    };

    expect(report.profiles[0]).toMatchObject({ profile: 'silent', authenticated: true });
    expect(report.profiles[0]?.['problem']).toMatch(/no answer within/);
    expect(report.profiles[1]).toMatchObject({ profile: 'stage', authenticated: true });
    expect(report.profiles[2]).toMatchObject({ profile: 'live', authenticated: true });
  });

  it('reports one profile when the session tool is given its name', async () => {
    const { slots } = twoSlots();
    const result = await tool('seatmap_session').run({ profile: 'live' }, serving(slots));

    expect(result).toMatchObject({ profile: 'live', baseUrl: 'https://editor.seatmap.pro' });
  });

  it('reports a profile that is not in the store yet', async () => {
    const missing: ProfileSlot = { name: 'later', session: () => undefined };
    const { slots } = twoSlots();
    const result = (await tool('seatmap_session').run({}, serving([...slots, missing]))) as {
      profiles: Array<Record<string, unknown>>;
    };

    expect(result.profiles[2]).toMatchObject({
      profile: 'later',
      baseUrl: null,
      authenticated: false,
      signIn: 'seatmap login --profile later --url <editor url>',
    });
  });

  it('refuses a profile the server does not serve', async () => {
    const { slots } = twoSlots();
    await expect(
      tool('seatmap_session').run({ profile: 'elsewhere' }, serving(slots)),
    ).rejects.toThrow(/does not serve a profile named "elsewhere"/);
  });
});
