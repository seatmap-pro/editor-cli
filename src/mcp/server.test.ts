import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApiClient } from '../api/client.js';
import { INVALID_PARAMS, METHOD_NOT_FOUND } from './protocol.js';
import type { JsonRpcRequest, JsonRpcResponse } from './protocol.js';
import { packageVersion } from '../cli/version.js';
import { AuthError } from '../cli/errors.js';
import {
  LATEST_PROTOCOL_VERSION,
  SERVER_NAME,
  SUPPORTED_PROTOCOL_VERSIONS,
  createHandler,
} from './server.js';
import { fixedSlot } from './sessions.js';
import type { McpSession, ProfileSlot } from './sessions.js';
import type { McpContext } from './tools.js';

function signedInClient(paths: string[] = []): ApiClient {
  return {
    requireAuth: () => undefined,
    hasSession: () => true,
    sessionExpiresAt: () => undefined,
    personalToken: () => undefined,
    getJson: async (path: string) => {
      paths.push(path);
      return { content: [] };
    },
    currentUser: async () => ({ success: true, user: { email: 'ops@example.test' } }),
  } as unknown as ApiClient;
}

function signedOutClient(baseUrl: string): ApiClient {
  return {
    requireAuth: () => {
      throw new AuthError(`Not authenticated against ${baseUrl}.`);
    },
    hasSession: () => false,
    sessionExpiresAt: () => undefined,
    getJson: async () => ({ content: [] }),
    currentUser: async () => ({ success: true }),
  } as unknown as ApiClient;
}

function slot(profileName: string, baseUrl: string, client: ApiClient): ProfileSlot {
  return fixedSlot({
    client,
    target: { profileName, baseUrl, token: 'token', refreshToken: undefined, orgId: undefined },
  });
}

function serving(slots: readonly ProfileSlot[], allowWrite = false): McpContext {
  return { slots, allowWrite, keepAlive: false, root: process.cwd() };
}

function context(allowWrite: boolean): McpContext {
  return serving([slot('test', 'http://localhost:8080', signedInClient())], allowWrite);
}

function request(method: string, params: Record<string, unknown> = {}, id = 1): JsonRpcRequest {
  return { id, method, params };
}

interface ToolListing {
  tools: Array<{ name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }>;
}

interface ToolCallResult {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}

function resultOf<T>(response: JsonRpcResponse | undefined): T {
  if (!response) throw new Error('expected a response');
  if (response.error) throw new Error(`expected a result, got ${response.error.message}`);
  return response.result as T;
}

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-server-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
});

afterEach(() => {
  delete process.env.SEATMAP_CLI_CONFIG;
  rmSync(dir, { recursive: true, force: true });
});

describe('initialize', () => {
  it('echoes a protocol version it supports', async () => {
    const response = await createHandler(context(false))(
      request('initialize', { protocolVersion: '2024-11-05' }),
    );
    expect(resultOf<{ protocolVersion: string }>(response).protocolVersion).toBe('2024-11-05');
  });

  it('falls back to the latest version for an unknown one', async () => {
    const response = await createHandler(context(false))(
      request('initialize', { protocolVersion: '1999-01-01' }),
    );
    expect(resultOf<{ protocolVersion: string }>(response).protocolVersion).toBe(
      LATEST_PROTOCOL_VERSION,
    );
  });

  it('advertises the tools capability and the package version', async () => {
    const response = await createHandler(context(false))(request('initialize'));
    const result = resultOf<{
      capabilities: { tools: unknown };
      serverInfo: { name: string; version: string };
    }>(response);

    expect(result.capabilities.tools).toBeDefined();
    expect(result.serverInfo.name).toBe(SERVER_NAME);
    expect(result.serverInfo.version).toBe(packageVersion());
    expect(packageVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('dispatch', () => {
  it('answers ping', async () => {
    const response = await createHandler(context(false))(request('ping'));
    expect(resultOf(response)).toEqual({});
  });

  it('stays silent for a notification', async () => {
    const handler = createHandler(context(false));
    expect(
      await handler({ id: undefined, method: 'notifications/initialized', params: {} }),
    ).toBeUndefined();
  });

  it('stays silent for a request with no id', async () => {
    const handler = createHandler(context(false));
    expect(await handler({ id: undefined, method: 'tools/list', params: {} })).toBeUndefined();
  });

  it('rejects an unsupported method', async () => {
    const handler = createHandler(context(false));
    await expect(handler(request('resources/list'))).rejects.toMatchObject({
      code: METHOD_NOT_FOUND,
    });
  });
});

describe('tools/list', () => {
  it('omits the write tool on a read-only server', async () => {
    const response = await createHandler(context(false))(request('tools/list'));
    const names = resultOf<ToolListing>(response).tools.map((entry) => entry.name);
    expect(names).toContain('seatmap_validate_spec');
    expect(names).not.toContain('seatmap_build');
  });

  it('includes the write tool once writes are allowed', async () => {
    const response = await createHandler(context(true))(request('tools/list'));
    const listing = resultOf<ToolListing>(response);
    const build = listing.tools.find((entry) => entry.name === 'seatmap_build');
    expect(build?.annotations.readOnlyHint).toBe(false);
  });

  it('marks read tools as read-only', async () => {
    const response = await createHandler(context(true))(request('tools/list'));
    const listing = resultOf<ToolListing>(response);
    const venues = listing.tools.find((entry) => entry.name === 'seatmap_list_venues');
    expect(venues?.annotations.readOnlyHint).toBe(true);
  });
});

describe('tools/call', () => {
  it('returns the tool payload as JSON text', async () => {
    const response = await createHandler(context(false))(
      request('tools/call', {
        name: 'seatmap_validate_spec',
        arguments: {
          spec: {
            schema: { name: 'Hall' },
            sections: [
              { name: 'A', type: 'grid', position: { x: 0, y: 0 }, rows: 2, seatsPerRow: 2 },
            ],
          },
        },
      }),
    );

    const result = resultOf<ToolCallResult>(response);
    expect(result.isError).toBe(false);
    const payload = JSON.parse(result.content[0]?.text ?? '{}') as { stats: { seats: number } };
    expect(payload.stats.seats).toBe(4);
  });

  it('reports a tool failure inside the result rather than as a protocol error', async () => {
    const response = await createHandler(context(false))(
      request('tools/call', { name: 'seatmap_validate_spec', arguments: { spec: { schema: {} } } }),
    );

    const result = resultOf<ToolCallResult>(response);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text.length).toBeGreaterThan(0);
  });

  it('reports a rejected argument inside the result, where the model reads it', async () => {
    const response = await createHandler(context(false))(
      request('tools/call', { name: 'seatmap_schema_summary', arguments: { schemaId: 'five' } }),
    );

    const result = resultOf<ToolCallResult>(response);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe('"schemaId" must be a whole number');
  });

  it('raises a protocol error for an unknown tool', async () => {
    const handler = createHandler(context(false));
    await expect(handler(request('tools/call', { name: 'nope' }))).rejects.toMatchObject({
      code: INVALID_PARAMS,
    });
  });

  it('raises a protocol error when a write tool is called read-only', async () => {
    const handler = createHandler(context(false));
    await expect(
      handler(request('tools/call', { name: 'seatmap_build', arguments: {} })),
    ).rejects.toThrow(/--allow-write/);
  });

  it('requires a tool name', async () => {
    const handler = createHandler(context(false));
    await expect(handler(request('tools/call', {}))).rejects.toMatchObject({
      code: INVALID_PARAMS,
    });
  });

  it('treats missing arguments as an empty object', async () => {
    const response = await createHandler(context(false))(
      request('tools/call', { name: 'seatmap_session' }),
    );
    const result = resultOf<ToolCallResult>(response);
    const payload = JSON.parse(result.content[0]?.text ?? '{}') as { writesEnabled: boolean };
    expect(payload.writesEnabled).toBe(false);
  });
});

describe('authentication', () => {
  function tokenless(): McpContext {
    const baseUrl = 'http://localhost:8080';
    return serving([slot('test', baseUrl, signedOutClient(baseUrl))]);
  }

  it('refuses a read tool without a session', async () => {
    const response = await createHandler(tokenless())(
      request('tools/call', { name: 'seatmap_list_venues' }),
    );
    const result = resultOf<ToolCallResult>(response);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/Not authenticated/);
  });

  it('names the command that signs the profile in', async () => {
    const response = await createHandler(tokenless())(
      request('tools/call', { name: 'seatmap_list_venues' }),
    );
    const text = resultOf<ToolCallResult>(response).content[0]?.text ?? '';
    expect(text).toContain('seatmap login --profile test --url http://localhost:8080');
    expect(text).toMatch(/without a restart/);
  });

  it.each([
    ['token', 'SEATMAP_TOKEN'],
    ['url', 'seatmap login --profile <name> --url http://localhost:8080'],
  ] as const)('names another way out when the %s was overridden', async (override, wayOut) => {
    const baseUrl = 'http://localhost:8080';
    const target: McpSession['target'] = {
      profileName: 'test',
      baseUrl,
      token: undefined,
      refreshToken: undefined,
      orgId: undefined,
      override,
    };
    const response = await createHandler(
      serving([fixedSlot({ client: signedOutClient(baseUrl), target })]),
    )(request('tools/call', { name: 'seatmap_list_venues' }));

    const text = resultOf<ToolCallResult>(response).content[0]?.text ?? '';
    expect(text).toContain(wayOut);
    expect(text).not.toContain('--profile test');
    expect(text).not.toMatch(/without a restart/);
  });

  const HALL = {
    schema: { name: 'Hall' },
    sections: [{ name: 'A', type: 'grid', position: { x: 0, y: 0 }, rows: 2, seatsPerRow: 2 }],
  };

  it('compiles a dry-run build for a profile that is not stored', async () => {
    const missing: ProfileSlot = { name: 'later', session: () => undefined };
    const response = await createHandler(serving([missing], true))(
      request('tools/call', { name: 'seatmap_build', arguments: { spec: HALL, dryRun: true } }),
    );
    const result = resultOf<ToolCallResult>(response);
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]?.text ?? '{}')).toMatchObject({
      applied: false,
      stats: { seats: 4 },
    });
  });

  it('refuses a real build for a profile that is not stored, with the sign-in command', async () => {
    const missing: ProfileSlot = { name: 'later', session: () => undefined };
    const response = await createHandler(serving([missing], true))(
      request('tools/call', { name: 'seatmap_build', arguments: { spec: HALL, venueId: 1 } }),
    );
    const result = resultOf<ToolCallResult>(response);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/No stored profile named "later"/);
    expect(result.content[0]?.text).toContain('seatmap login --profile later --url <editor url>');
  });

  it('names the sign-in command when a build finds the profile signed out', async () => {
    const baseUrl = 'http://localhost:8080';
    const response = await createHandler(
      serving([slot('test', baseUrl, signedOutClient(baseUrl))], true),
    )(request('tools/call', { name: 'seatmap_build', arguments: { spec: HALL, venueId: 1 } }));
    const text = resultOf<ToolCallResult>(response).content[0]?.text ?? '';
    expect(text).toMatch(/Not authenticated/);
    expect(text).toContain('seatmap login --profile test --url http://localhost:8080');
  });

  it('reports a profile that is missing from the store as a tool failure', async () => {
    const missing: ProfileSlot = { name: 'later', session: () => undefined };
    const response = await createHandler(serving([missing]))(
      request('tools/call', { name: 'seatmap_list_venues' }),
    );
    const result = resultOf<ToolCallResult>(response);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/No stored profile named "later"/);
    expect(result.content[0]?.text).toContain('seatmap login --profile later --url <editor url>');
  });

  it('still answers the session tool without one', async () => {
    const response = await createHandler(tokenless())(
      request('tools/call', { name: 'seatmap_session' }),
    );
    const result = resultOf<ToolCallResult>(response);
    expect(result.isError).toBe(false);
  });

  it('still compiles a spec without one', async () => {
    const response = await createHandler(tokenless())(
      request('tools/call', {
        name: 'seatmap_validate_spec',
        arguments: {
          spec: {
            schema: { name: 'Hall' },
            sections: [
              { name: 'A', type: 'grid', position: { x: 0, y: 0 }, rows: 2, seatsPerRow: 2 },
            ],
          },
        },
      }),
    );
    expect(resultOf<ToolCallResult>(response).isError).toBe(false);
  });
});

describe('error detail', () => {
  it('carries the hint through to the tool result', async () => {
    const response = await createHandler(context(false))(
      request('tools/call', {
        name: 'seatmap_validate_spec',
        arguments: { path: 'spec.mjs' },
      }),
    );
    const result = resultOf<ToolCallResult>(response);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/only JSON specs are accepted/);
    expect(result.content[0]?.text).toMatch(/Compile the module to JSON first/);
  });
});

describe('protocol versions', () => {
  it('no longer advertises a revision whose batching it cannot serve', () => {
    const supported: readonly string[] = SUPPORTED_PROTOCOL_VERSIONS;
    expect(supported).not.toContain('2025-03-26');
  });
});

describe('tool annotations', () => {
  it('marks the write tool destructive', async () => {
    const response = await createHandler(context(true))(request('tools/list'));
    const listing = resultOf<ToolListing>(response);
    const build = listing.tools.find((entry) => entry.name === 'seatmap_build');
    expect(build?.annotations.destructiveHint).toBe(true);
  });
});

describe('several profiles', () => {
  function two(): { context: McpContext; stagePaths: string[]; livePaths: string[] } {
    const stagePaths: string[] = [];
    const livePaths: string[] = [];
    return {
      stagePaths,
      livePaths,
      context: serving([
        slot('stage', 'https://editor.example.test', signedInClient(stagePaths)),
        slot('live', 'https://editor.seatmap.pro', signedInClient(livePaths)),
      ]),
    };
  }

  interface SchemaListing {
    tools: Array<{
      name: string;
      inputSchema: { properties: Record<string, { enum?: string[] }>; required?: string[] };
    }>;
  }

  it('names the profiles in the instructions', async () => {
    const response = await createHandler(two().context)(request('initialize'));
    const { instructions } = resultOf<{ instructions: string }>(response);
    expect(instructions).toMatch(/stage \(https:\/\/editor\.example\.test\)/);
    expect(instructions).toMatch(/live \(https:\/\/editor\.seatmap\.pro, production\)/);
    expect(instructions).toMatch(/"profile" argument/);
    expect(instructions).toMatch(/When this connection opened/);
  });

  it('keeps the instructions free of profile talk while one is served', async () => {
    const response = await createHandler(context(false))(request('initialize'));
    expect(resultOf<{ instructions: string }>(response).instructions).not.toMatch(
      /several editor instances/,
    );
  });

  it('lists a required profile on tools that talk to an editor', async () => {
    const response = await createHandler(two().context)(request('tools/list'));
    const listing = resultOf<SchemaListing>(response);
    const venues = listing.tools.find((entry) => entry.name === 'seatmap_list_venues');
    const validate = listing.tools.find((entry) => entry.name === 'seatmap_validate_spec');

    expect(venues?.inputSchema.required).toEqual(['profile']);
    expect(venues?.inputSchema.properties['profile']?.enum).toEqual(['stage', 'live']);
    expect(validate?.inputSchema.properties['profile']).toBeUndefined();
  });

  it('lists no profile while one is served', async () => {
    const response = await createHandler(context(false))(request('tools/list'));
    const listing = resultOf<SchemaListing>(response);
    const venues = listing.tools.find((entry) => entry.name === 'seatmap_list_venues');
    expect(venues?.inputSchema.properties['profile']).toBeUndefined();
  });

  it('sends a call to the profile it names and to no other', async () => {
    const { context: several, stagePaths, livePaths } = two();
    const response = await createHandler(several)(
      request('tools/call', { name: 'seatmap_list_venues', arguments: { profile: 'live' } }),
    );

    expect(resultOf<ToolCallResult>(response).isError).toBe(false);
    expect(livePaths).toEqual(['/api/venues/']);
    expect(stagePaths).toEqual([]);
  });

  it('refuses a call that names no profile', async () => {
    const { context: several, stagePaths, livePaths } = two();
    const response = await createHandler(several)(
      request('tools/call', { name: 'seatmap_list_venues' }),
    );

    const result = resultOf<ToolCallResult>(response);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/"profile" is required.*ask when that is not clear/);
    expect([...stagePaths, ...livePaths]).toEqual([]);
  });

  it('refuses a profile it does not serve', async () => {
    const response = await createHandler(two().context)(
      request('tools/call', { name: 'seatmap_list_venues', arguments: { profile: 'dev' } }),
    );

    const result = resultOf<ToolCallResult>(response);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/does not serve a profile named "dev"/);
  });

  it('accepts the served name while one profile is served, and no other', async () => {
    const handler = createHandler(context(false));
    const named = await handler(
      request('tools/call', { name: 'seatmap_list_venues', arguments: { profile: 'test' } }),
    );
    expect(resultOf<ToolCallResult>(named).isError).toBe(false);

    const other = await handler(
      request('tools/call', { name: 'seatmap_list_venues', arguments: { profile: 'live' } }),
    );
    expect(resultOf<ToolCallResult>(other).isError).toBe(true);
  });

  it('refuses to build against the production profile even with writes allowed', async () => {
    const { context: several } = two();
    const response = await createHandler({ ...several, allowWrite: true })(
      request('tools/call', {
        name: 'seatmap_build',
        arguments: {
          profile: 'live',
          venueId: 1,
          spec: {
            schema: { name: 'Hall' },
            sections: [
              { name: 'A', type: 'grid', position: { x: 0, y: 0 }, rows: 2, seatsPerRow: 2 },
            ],
          },
        },
      }),
    );

    const result = resultOf<ToolCallResult>(response);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/Refusing to build schema "Hall" against production/);
    expect(result.content[0]?.text).not.toContain('--force');
  });
});
