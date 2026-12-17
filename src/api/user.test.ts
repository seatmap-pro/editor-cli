import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiClient } from './client.js';
import { withNamedUserFields } from './user.js';

const BASE_URL = 'https://editor.example.com';

const STORED_USER = {
  id: 4,
  email: 'ops@example.com',
  firstName: 'Olive',
  lastName: 'Parker',
  enabled: true,
  roles: ['ROLE_ADMIN'],
  organizationId: 7,
  organizationName: 'Harbour Hall',
  organizationConfig: { webhooks: { enabled: true, targetUrl: 'https://hooks.example.com/7' } },
  publicKey: 'public-key-of-7',
  organizationToken: 'organization-token-of-7',
  tenantToken: 'tenant-token-of-3',
  tenantId: 3,
  organizations: [
    {
      id: 7,
      name: 'Harbour Hall',
      type: 'DEFAULT',
      role: 'ROLE_ADMIN',
      publicKey: 'public-key-of-7',
      organizationToken: 'organization-token-of-7',
      tenantToken: 'tenant-token-of-3',
      tenantId: 3,
    },
    {
      id: 8,
      name: 'Quay Theatre',
      role: 'ROLE_USER',
      organizationToken: 'organization-token-of-8',
      tenantToken: 'tenant-token-of-3',
    },
  ],
};

const NAMED_USER = {
  id: 4,
  email: 'ops@example.com',
  firstName: 'Olive',
  lastName: 'Parker',
  roles: ['ROLE_ADMIN'],
  organizationId: 7,
  organizationName: 'Harbour Hall',
  organizations: [
    { id: 7, name: 'Harbour Hall', role: 'ROLE_ADMIN' },
    { id: 8, name: 'Quay Theatre', role: 'ROLE_USER' },
  ],
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-user-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SEATMAP_CLI_CONFIG;
  rmSync(dir, { recursive: true, force: true });
});

function answerWith(body: object): ApiClient {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
  );
  return new ApiClient({ baseUrl: BASE_URL, token: 'access', refreshToken: 'refresh' });
}

describe('the signed-in user', () => {
  it('keeps who it is, its roles and its organizations', async () => {
    const client = answerWith({ success: true, user: STORED_USER });

    const response = await client.currentUser();

    expect(response).toEqual({ success: true, user: NAMED_USER });
  });

  it('arrives without API tokens, keys or settings', async () => {
    const client = answerWith({ success: true, user: STORED_USER });

    const text = JSON.stringify(await client.currentUser());

    expect(text).not.toMatch(/token|key|config|hooks/i);
  });

  it('is reduced in the same way on sign-in, next to the session tokens', async () => {
    const client = answerWith({
      success: true,
      token: 'access-2',
      refreshToken: 'refresh-2',
      user: STORED_USER,
    });

    const response = await client.login('ops@example.com', 'secret');

    expect(response).toEqual({
      success: true,
      token: 'access-2',
      refreshToken: 'refresh-2',
      user: NAMED_USER,
    });
  });

  it('leaves an answer without a user as it is', () => {
    expect(withNamedUserFields({ success: false, error: 'Expired' })).toEqual({
      success: false,
      error: 'Expired',
    });
  });
});
