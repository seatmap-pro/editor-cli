import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getProfile, resolveTarget, saveProfile } from '../config/profiles.js';
import type { Profile } from '../config/profiles.js';
import { clientFor } from './targetClient.js';

const STAGE = 'https://editor.example.test';
const OTHER = 'https://other.example.test';
const SIGNED_IN: Profile = {
  baseUrl: STAGE,
  token: 'stored-access',
  refreshToken: 'stored-refresh',
  orgId: 4,
};

interface Sent {
  url: string;
  authorization: string | undefined;
  body: string;
}

let dir: string;
let sent: Sent[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-target-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
  delete process.env.SEATMAP_TOKEN;
  delete process.env.SEATMAP_API_URL;
  saveProfile('stage', SIGNED_IN);
  sent = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { headers?: Record<string, string>; body?: string } = {}) => {
      sent.push({ url, authorization: init.headers?.['Authorization'], body: init.body ?? '' });
      return url.endsWith('/api/auth/refresh')
        ? new Response(JSON.stringify({ token: 'renewed-access', refreshToken: 'renewed-refresh' }))
        : new Response('', { status: 401 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SEATMAP_CLI_CONFIG;
  delete process.env.SEATMAP_TOKEN;
  rmSync(dir, { recursive: true, force: true });
});

describe('a client for another instance than the profile belongs to', () => {
  it('sends nothing the profile stores', async () => {
    const client = clientFor(resolveTarget({ profile: 'stage', url: OTHER }));

    expect(client.hasSession()).toBe(false);
    expect(client.freshestRefreshToken()).toBeUndefined();
    expect(client.orgId).toBeUndefined();
    await expect(client.refreshSession()).resolves.toBe('refused');
    expect(sent).toEqual([]);
  });

  it('says how to sign in without replacing the stored profile', () => {
    const client = clientFor(resolveTarget({ profile: 'stage', url: OTHER }));

    expect(() => client.requireAuth()).toThrow(
      expect.objectContaining({ hint: expect.stringMatching(/--profile <name> --url/) }),
    );
  });
});

describe('a client with a token from the environment', () => {
  beforeEach(() => {
    process.env.SEATMAP_TOKEN = 'environment-access';
  });

  it('never falls back to the stored session', async () => {
    const client = clientFor(resolveTarget({ profile: 'stage' }));

    await expect(client.getJson('/api/venues/')).rejects.toMatchObject({
      name: 'AuthError',
      hint: expect.stringContaining('SEATMAP_TOKEN'),
    });

    expect(sent.map(({ url, authorization }) => ({ url, authorization }))).toEqual([
      { url: `${STAGE}/api/venues/?orgId=4`, authorization: 'Bearer environment-access' },
    ]);
    expect(getProfile('stage')).toEqual(SIGNED_IN);
  });

  it('has nothing to renew in the background', () => {
    const client = clientFor(resolveTarget({ profile: 'stage' }));

    expect(client.freshestRefreshToken()).toBeUndefined();
  });
});

describe('a client for a stored profile', () => {
  it('renews the stored session and keeps the profile up to date', async () => {
    const client = clientFor(resolveTarget({ profile: 'stage', url: `${STAGE}/` }));

    await expect(client.refreshSession()).resolves.toBe('renewed');

    expect(JSON.parse(sent[0]?.body ?? '{}')).toEqual({ refreshToken: 'stored-refresh' });
    expect(getProfile('stage')).toMatchObject({
      token: 'renewed-access',
      refreshToken: 'renewed-refresh',
    });
  });
});
