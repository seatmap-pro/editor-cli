import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getProfile, resolveTarget, saveProfile, updateProfile } from './profiles.js';

const OVERRIDES = ['SEATMAP_API_URL', 'SEATMAP_TOKEN', 'SEATMAP_PROFILE'] as const;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-profiles-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
  for (const name of OVERRIDES) delete process.env[name];
});

afterEach(() => {
  delete process.env.SEATMAP_CLI_CONFIG;
  for (const name of OVERRIDES) delete process.env[name];
  rmSync(dir, { recursive: true, force: true });
});

describe('the profile store', () => {
  it('keeps the file private and leaves no temporary file behind', () => {
    saveProfile('stage', { baseUrl: 'https://editor.example.com', token: 'access' });
    updateProfile('stage', { token: 'renewed' });

    expect(readdirSync(dir)).toEqual(['cli.json']);
    expect(statSync(join(dir, 'cli.json')).mode & 0o777).toBe(0o600);
    expect(getProfile('stage')?.token).toBe('renewed');
  });

  it('does not write through a temporary file another process may be using', () => {
    const shared = join(dir, 'cli.json.tmp');
    writeFileSync(shared, 'written by another process');

    saveProfile('stage', { baseUrl: 'https://editor.example.com', token: 'access' });

    expect(readdirSync(dir).sort()).toEqual(['cli.json', 'cli.json.tmp']);
    expect(getProfile('stage')?.token).toBe('access');
  });

  it('gives a personal access token precedence over another stored refresh token', () => {
    const personalToken = {
      id: 12,
      name: 'laptop',
      expiresAt: '2030-04-01T12:00:00Z',
      secret: 'personal-secret',
    };
    saveProfile('stage', {
      baseUrl: 'https://editor.example.com',
      refreshToken: 'ordinary',
      personalToken,
    });

    expect(getProfile('stage')).toEqual({
      baseUrl: 'https://editor.example.com',
      refreshToken: 'personal-secret',
      personalToken,
    });
  });

  it('updates nothing for a profile that is not stored', () => {
    updateProfile('missing', { token: 'access' });

    expect(getProfile('missing')).toBeUndefined();
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('resolveTarget', () => {
  const STAGE = 'https://editor.example.test';
  const OTHER = 'https://other.example.test';

  beforeEach(() => {
    saveProfile('stage', { baseUrl: STAGE, token: 'access', refreshToken: 'refresh', orgId: 4 });
  });

  it('takes the target and the session from the stored profile', () => {
    expect(resolveTarget({ profile: 'stage' })).toEqual({
      profileName: 'stage',
      baseUrl: STAGE,
      token: 'access',
      refreshToken: 'refresh',
      orgId: 4,
      override: undefined,
    });
  });

  it('takes the personal access token before any other stored refresh token', () => {
    saveProfile('stage', {
      baseUrl: STAGE,
      token: 'access',
      refreshToken: 'ordinary',
      personalToken: {
        id: 12,
        name: 'laptop',
        expiresAt: '2030-04-01T12:00:00Z',
        secret: 'personal-secret',
      },
    });

    expect(resolveTarget({ profile: 'stage' }).refreshToken).toBe('personal-secret');
    expect(resolveTarget({ profile: 'stage', url: OTHER }).refreshToken).toBeUndefined();
  });

  it('keeps the stored session when the same instance is named again', () => {
    expect(resolveTarget({ profile: 'stage', url: `${STAGE}/` })).toMatchObject({
      token: 'access',
      refreshToken: 'refresh',
      orgId: 4,
      override: undefined,
    });
  });

  it.each(['--url', 'SEATMAP_API_URL'])(
    'keeps the stored session and organization away from another instance named by %s',
    (source) => {
      if (source !== '--url') process.env[source] = OTHER;

      expect(
        resolveTarget({ profile: 'stage', url: source === '--url' ? OTHER : undefined }),
      ).toEqual({
        profileName: 'stage',
        baseUrl: OTHER,
        token: undefined,
        refreshToken: undefined,
        orgId: undefined,
        override: 'url',
      });
    },
  );

  it('takes an organization that is named for another instance', () => {
    expect(resolveTarget({ profile: 'stage', url: OTHER, org: 9 }).orgId).toBe(9);
  });

  it('does not call a profile that is not stored an override', () => {
    expect(resolveTarget({ profile: 'later', url: OTHER }).override).toBeUndefined();
  });

  it('never pairs a token from the environment with the stored refresh token', () => {
    process.env.SEATMAP_TOKEN = 'environment-access';

    expect(resolveTarget({ profile: 'stage' })).toEqual({
      profileName: 'stage',
      baseUrl: STAGE,
      token: 'environment-access',
      refreshToken: undefined,
      orgId: 4,
      override: 'token',
    });
  });

  it.each(['', ' \n'])('treats a variable that holds %j as one that is not set', (blank) => {
    for (const name of OVERRIDES) process.env[name] = blank;

    expect(resolveTarget({ profile: 'stage' })).toMatchObject({
      baseUrl: STAGE,
      token: 'access',
      override: undefined,
    });
    expect(resolveTarget({}).profileName).toBe('stage');
  });

  it('drops the white space around a variable', () => {
    process.env.SEATMAP_PROFILE = ' stage ';
    process.env.SEATMAP_API_URL = ` ${OTHER}\n`;
    process.env.SEATMAP_TOKEN = 'environment-access\n';

    expect(resolveTarget({})).toMatchObject({
      profileName: 'stage',
      baseUrl: OTHER,
      token: 'environment-access',
    });
  });
});
