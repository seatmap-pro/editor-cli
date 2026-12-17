import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiClient } from '../api/client.js';
import { createHandler } from './server.js';
import { fixedSlot } from './sessions.js';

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

async function answerOf(
  tool: string,
  args: Record<string, unknown>,
  served: object,
): Promise<string> {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(served), { status: 200 })),
  );
  const target = {
    profileName: 'staging',
    baseUrl: BASE_URL,
    token: 'access',
    refreshToken: undefined,
    orgId: undefined,
  };
  const client = new ApiClient({ baseUrl: BASE_URL, token: 'access' });
  const handler = createHandler({
    slots: [fixedSlot({ client, target })],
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
