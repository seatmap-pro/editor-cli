import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiClient } from '../api/client.js';
import { saveProfile } from '../config/profiles.js';
import { createHandler } from './server.js';
import { fixedSlot, storedSlot } from './sessions.js';
import type { ProfileSlot } from './sessions.js';

const BASE_URL = 'https://editor.example.com';
const SECRETS = ['organization-token-of-7', 'tenant-token-of-3', 'private-key-of-7'];

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-secrets-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SEATMAP_CLI_CONFIG;
  rmSync(dir, { recursive: true, force: true });
});

function accessTokenSlot(): ProfileSlot {
  const target = {
    profileName: 'staging',
    baseUrl: BASE_URL,
    token: 'access',
    refreshToken: undefined,
    orgId: undefined,
  };
  return fixedSlot({ client: new ApiClient({ baseUrl: BASE_URL, token: 'access' }), target });
}

async function answerOf(
  tool: string,
  args: Record<string, unknown>,
  served: object,
  slot: ProfileSlot = accessTokenSlot(),
): Promise<string> {
  return answerTo(tool, args, async () => new Response(JSON.stringify(served)), slot);
}

async function answerTo(
  tool: string,
  args: Record<string, unknown>,
  respond: (url: string, init: { body?: string }) => Promise<Response>,
  slot: ProfileSlot,
): Promise<string> {
  vi.stubGlobal('fetch', vi.fn(respond));
  const handler = createHandler({
    slots: [slot],
    allowWrite: false,
    keepAlive: false,
    root: undefined,
  });

  const response = await handler({
    id: 1,
    method: 'tools/call',
    params: { name: tool, arguments: args },
  });
  const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
  expect(result.isError).toBe(false);
  return result.content[0]?.text ?? '';
}

describe('secrets in tool answers', () => {
  it('names the signed-in account without its API tokens', async () => {
    const text = await answerOf(
      'seatmap_session',
      {},
      {
        success: true,
        user: {
          id: 4,
          email: 'ops@example.com',
          roles: ['ROLE_ADMIN'],
          organizationToken: 'organization-token-of-7',
          tenantToken: 'tenant-token-of-3',
          organizations: [
            {
              id: 7,
              name: 'Harbour Hall',
              role: 'ROLE_ADMIN',
              organizationToken: 'organization-token-of-7',
              tenantToken: 'tenant-token-of-3',
            },
          ],
        },
      },
    );

    expect(JSON.parse(text)).toMatchObject({
      authenticated: true,
      user: {
        email: 'ops@example.com',
        roles: ['ROLE_ADMIN'],
        organizations: [{ id: 7, name: 'Harbour Hall', role: 'ROLE_ADMIN' }],
      },
    });
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  function holdPersonalToken(): void {
    saveProfile('staging', {
      baseUrl: BASE_URL,
      token: 'stored-access',
      refreshToken: 'personal-secret',
      personalToken: {
        id: 12,
        name: 'laptop',
        expiresAt: '2030-04-01T12:00:00Z',
        secret: 'personal-secret',
      },
    });
  }

  it('reports a refused sign-in without the token that the instance repeats', async () => {
    holdPersonalToken();

    const text = await answerTo(
      'seatmap_session',
      {},
      async (_, { body }) =>
        new Response(JSON.stringify({ error: `No: ${body}` }), { status: 401 }),
      storedSlot('staging'),
    );

    expect(JSON.parse(text)).toMatchObject({
      authenticated: false,
      problem: expect.stringContaining('[removed]') as string,
    });
    expect(text).not.toContain('personal-secret');
  });

  it('describes a stored personal access token without its secret', async () => {
    holdPersonalToken();

    const text = await answerOf('seatmap_session', {}, { success: true }, storedSlot('staging'));

    expect(JSON.parse(text)).toMatchObject({
      authenticated: true,
      signedInWith: 'personal access token',
      sessionExpiresAt: '2030-04-01T12:00:00.000Z',
    });
    expect(text).not.toContain('personal-secret');
    expect(text).not.toContain('stored-access');
  });

  it('drops secret fields from objects a tool passes through', async () => {
    const text = await answerOf(
      'seatmap_get_schema',
      { venueId: 1, schemaId: 2 },
      {
        id: 2,
        name: 'Main hall',
        venue: { id: 1, name: 'Harbour Hall', organizationToken: 'organization-token-of-7' },
        owners: [{ id: 7, privateKey: 'private-key-of-7', private_key: 'private-key-of-7' }],
        clientSecret: 'tenant-token-of-3',
        password: 'tenant-token-of-3',
        apiKey: 'private-key-of-7',
        authorization: 'organization-token-of-7',
        credentials: { user: 'tenant-token-of-3' },
      },
    );

    expect(JSON.parse(text)).toEqual({
      id: 2,
      name: 'Main hall',
      venue: { id: 1, name: 'Harbour Hall' },
      owners: [{ id: 7 }],
    });
  });
});
