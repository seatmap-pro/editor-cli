import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UsageError } from '../cli/errors.js';
import { saveProfile } from '../config/profiles.js';
import { profileNames, profileSlots } from './launch.js';
import type { McpLaunchOptions } from './launch.js';

const OVERRIDES = ['SEATMAP_API_URL', 'SEATMAP_TOKEN', 'SEATMAP_PROFILE'] as const;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-launch-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
  for (const name of OVERRIDES) delete process.env[name];
});

afterEach(() => {
  delete process.env.SEATMAP_CLI_CONFIG;
  for (const name of OVERRIDES) delete process.env[name];
  rmSync(dir, { recursive: true, force: true });
});

function options(overrides: Partial<McpLaunchOptions>): McpLaunchOptions {
  return { profiles: [], allowWrite: false, keepAlive: false, root: undefined, ...overrides };
}

describe('profileNames', () => {
  it('accepts repeated values and comma-separated lists alike', () => {
    expect(profileNames(['stage', 'live, local'])).toEqual(['stage', 'live', 'local']);
  });

  it('drops blanks and repeats', () => {
    expect(profileNames(['stage,,', ' ', 'stage'])).toEqual(['stage']);
  });
});

describe('profileSlots', () => {
  it('serves each named profile from the store', () => {
    saveProfile('stage', { baseUrl: 'https://editor.example.test', token: 'stage-token' });
    saveProfile('live', { baseUrl: 'https://editor.seatmap.pro', token: 'live-token' });

    const slots = profileSlots(options({ profiles: ['stage', 'live'] }));

    expect(slots.map((slot) => slot.name)).toEqual(['stage', 'live']);
    expect(slots.map((slot) => slot.session()?.client.baseUrl)).toEqual([
      'https://editor.example.test',
      'https://editor.seatmap.pro',
    ]);
  });

  it('starts with a profile that is not stored yet', () => {
    const [slot] = profileSlots(options({ profiles: ['stage', 'later'] })).slice(1);
    expect(slot?.name).toBe('later');
    expect(slot?.session()).toBeUndefined();
  });

  it.each([{ url: 'https://editor.example.test' }, { org: 5 }])(
    'refuses %j together with several profiles',
    (override) => {
      expect(() => profileSlots(options({ profiles: ['stage', 'live'], ...override }))).toThrow(
        UsageError,
      );
    },
  );

  it.each(['SEATMAP_API_URL', 'SEATMAP_TOKEN'])(
    'refuses %s together with several profiles',
    (name) => {
      process.env[name] = 'one-target-only';
      expect(() => profileSlots(options({ profiles: ['stage', 'live'] }))).toThrow(
        new RegExp(`${name} names one target`),
      );
    },
  );

  it('follows the store for a single profile without overrides', () => {
    const [slot] = profileSlots(options({ profiles: ['stage'] }));
    expect(slot?.session()).toBeUndefined();

    saveProfile('stage', { baseUrl: 'https://editor.example.test', token: 'stage-token' });

    expect(slot?.session()?.target.baseUrl).toBe('https://editor.example.test');
  });

  it('falls back to the current profile when none is named', () => {
    saveProfile('local', { baseUrl: 'http://localhost:8080', token: 'local-token' });

    const [slot] = profileSlots(options({}));

    expect(slot?.name).toBe('local');
  });

  it('pins the target at startup when the URL is overridden', () => {
    saveProfile('stage', { baseUrl: 'https://editor.example.test', token: 'stage-token' });

    const [slot] = profileSlots(options({ profiles: ['stage'], url: 'http://localhost:9090' }));
    saveProfile('stage', { baseUrl: 'https://other.example.test', token: 'stage-token' });

    expect(slot?.session()?.target.baseUrl).toBe('http://localhost:9090');
  });

  it('keeps the stored session out of a target on another instance', () => {
    const baseUrl = 'https://editor.example.test';
    saveProfile('stage', { baseUrl, token: 'stage-token', refreshToken: 'stage-refresh' });

    const [slot] = profileSlots(options({ profiles: ['stage'], url: 'http://localhost:9090' }));
    const client = slot?.session()?.client;

    expect(client?.hasSession()).toBe(false);
    expect(client?.freshestRefreshToken()).toBeUndefined();
  });

  it('pins the target at startup when a token comes from the environment', () => {
    process.env.SEATMAP_TOKEN = 'token-from-environment';

    const [slot] = profileSlots(options({ profiles: ['stage'] }));

    expect(slot?.session()?.target.token).toBe('token-from-environment');
  });

  it('does not renew the stored session on behalf of a token from the environment', () => {
    const baseUrl = 'https://editor.example.test';
    saveProfile('stage', { baseUrl, token: 'stage-token', refreshToken: 'stage-refresh' });
    process.env.SEATMAP_TOKEN = 'token-from-environment';

    const [slot] = profileSlots(options({ profiles: ['stage'], keepAlive: true }));

    expect(slot?.session()?.client.freshestRefreshToken()).toBeUndefined();
  });

  it.each(['SEATMAP_API_URL', 'SEATMAP_TOKEN'])('ignores an empty %s', (name) => {
    process.env[name] = '';

    expect(() => profileSlots(options({ profiles: ['stage', 'live'] }))).not.toThrow();
  });
});
