import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApiClient } from '../api/client.js';
import { AuthError } from '../cli/errors.js';
import { deleteProfile, getProfile, saveProfile } from '../config/profiles.js';
import { INVALID_PARAMS } from './protocol.js';
import {
  describeSlots,
  fixedSlot,
  openSession,
  requestedSlot,
  selectedSlot,
  signInAdvice,
  storedSlot,
} from './sessions.js';
import type { McpSession, ProfileSlot } from './sessions.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-sessions-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
  delete process.env.SEATMAP_CLI_PRODUCTION_HOSTS;
});

afterEach(() => {
  delete process.env.SEATMAP_CLI_CONFIG;
  rmSync(dir, { recursive: true, force: true });
});

function named(...names: string[]): ProfileSlot[] {
  return names.map((name) => ({ name, session: () => undefined }));
}

describe('storedSlot', () => {
  it('has no session while the profile is missing from the store', () => {
    expect(storedSlot('stage').session()).toBeUndefined();
  });

  it('opens the profile once it is stored, without a restart', () => {
    const slot = storedSlot('stage');
    expect(slot.session()).toBeUndefined();

    saveProfile('stage', { baseUrl: 'https://editor.example.test/', token: 'access', orgId: 7 });

    const session = slot.session();
    expect(session?.target).toMatchObject({
      profileName: 'stage',
      baseUrl: 'https://editor.example.test',
      orgId: 7,
    });
    expect(session?.client.baseUrl).toBe('https://editor.example.test');
    expect(session?.client.hasSession()).toBe(true);
  });

  it('keeps one client while the stored session stays the same', () => {
    saveProfile('stage', { baseUrl: 'https://editor.example.test', token: 'access' });
    const slot = storedSlot('stage');
    const first = slot.session();

    saveProfile('stage', { baseUrl: 'https://editor.example.test/', token: 'access' });

    expect(slot.session()).toBe(first);
  });

  it('moves to a new sign-in on the same instance at once', () => {
    const baseUrl = 'https://editor.example.test';
    saveProfile('stage', { baseUrl, token: 'viewer-access', refreshToken: 'viewer-refresh' });
    const slot = storedSlot('stage');
    expect(slot.session()?.client.accessToken).toBe('viewer-access');

    saveProfile('stage', { baseUrl, token: 'admin-access', refreshToken: 'admin-refresh' });

    const session = slot.session();
    expect(session?.client.accessToken).toBe('admin-access');
    expect(session?.client.sessionRefreshToken).toBe('admin-refresh');
  });

  describe('with a personal access token', () => {
    const baseUrl = 'https://editor.example.test';
    const personalToken = {
      id: 12,
      name: 'laptop',
      expiresAt: '2030-04-01T12:00:00Z',
      secret: 'personal-secret',
    };
    const withToken = { baseUrl, token: 'token-access', refreshToken: 'personal-secret' };

    it('moves to it as soon as it is stored', () => {
      saveProfile('stage', { baseUrl, token: 'access', refreshToken: 'ordinary' });
      const slot = storedSlot('stage');
      expect(slot.session()?.client.personalToken()).toBeUndefined();

      saveProfile('stage', { ...withToken, personalToken });

      const session = slot.session();
      expect(session?.client.sessionRefreshToken).toBe('personal-secret');
      expect(session?.client.personalToken()?.id).toBe(12);
    });

    it('keeps its client while the token stays the same', () => {
      saveProfile('stage', { ...withToken, personalToken });
      const slot = storedSlot('stage');
      const first = slot.session();

      saveProfile('stage', { ...withToken, refreshToken: 'ordinary', personalToken });

      expect(slot.session()).toBe(first);
    });
  });

  describe('after its client renewed the session', () => {
    const baseUrl = 'https://editor.example.test';
    const signedIn = { baseUrl, token: 'old-access', refreshToken: 'old-refresh' };

    beforeEach(() => {
      vi.stubGlobal('fetch', () =>
        Promise.resolve(
          new Response(
            JSON.stringify({ success: true, token: 'new-access', refreshToken: 'new-refresh' }),
          ),
        ),
      );
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('keeps that client', async () => {
      saveProfile('stage', signedIn);
      const slot = storedSlot('stage');
      const first = slot.session();
      await first?.client.refreshSession();

      expect(getProfile('stage')?.token).toBe('new-access');
      expect(slot.session()).toBe(first);
    });

    it('keeps that client when the store did not take the renewed session', async () => {
      saveProfile('stage', signedIn);
      const slot = storedSlot('stage');
      const first = slot.session();
      await first?.client.refreshSession();
      saveProfile('stage', signedIn);

      expect(slot.session()).toBe(first);
      expect(slot.session()?.client.accessToken).toBe('new-access');
    });
  });

  it('follows a change of the stored organization', () => {
    const stored = { baseUrl: 'https://editor.example.test', token: 'access' };
    saveProfile('stage', { ...stored, orgId: 7 });
    const slot = storedSlot('stage');
    expect(slot.session()?.client.orgId).toBe(7);

    saveProfile('stage', { ...stored, orgId: 8 });

    expect(slot.session()?.client.orgId).toBe(8);
    expect(slot.session()?.target.orgId).toBe(8);
  });

  it('follows a profile that is pointed at another instance', () => {
    saveProfile('stage', { baseUrl: 'https://editor.example.test', token: 'access' });
    const slot = storedSlot('stage');
    const first = slot.session();

    saveProfile('stage', { baseUrl: 'https://other.example.test', token: 'access' });

    const second = slot.session();
    expect(second).not.toBe(first);
    expect(second?.client.baseUrl).toBe('https://other.example.test');
  });

  it('drops the session when the profile is removed', () => {
    saveProfile('stage', { baseUrl: 'https://editor.example.test', token: 'access' });
    const slot = storedSlot('stage');
    expect(slot.session()).toBeDefined();

    deleteProfile('stage');

    expect(slot.session()).toBeUndefined();
  });
});

describe('fixedSlot', () => {
  it('serves the session it was given under its profile name', () => {
    const session = {
      client: {} as ApiClient,
      target: {
        profileName: 'local',
        baseUrl: 'http://localhost:8080',
        token: undefined,
        refreshToken: undefined,
        orgId: undefined,
      },
    };
    const slot = fixedSlot(session);

    expect(slot.name).toBe('local');
    expect(slot.session()).toBe(session);
  });
});

describe('choosing a slot', () => {
  it('uses the only slot when no profile is named', () => {
    const slots = named('stage');
    expect(selectedSlot({}, slots)).toBe(slots[0]);
  });

  it('uses the slot that is named', () => {
    const slots = named('stage', 'live');
    expect(selectedSlot({ profile: 'live' }, slots)).toBe(slots[1]);
  });

  it('demands a name when several slots are served', () => {
    expect(() => selectedSlot({}, named('stage', 'live'))).toThrow(
      /"profile" is required.*stage, live/,
    );
  });

  it('refuses a name it does not serve and lists the ones it does', () => {
    expect(() => selectedSlot({ profile: 'dev' }, named('stage', 'live'))).toThrow(
      /does not serve a profile named "dev"\. It serves: stage, live\./,
    );
  });

  it.each([[''], [7], [['stage']]])('rejects %j as a profile name', (profile) => {
    expect(() => requestedSlot({ profile }, named('stage'))).toThrow(
      expect.objectContaining({ code: INVALID_PARAMS }),
    );
  });

  it('treats a null profile as absent', () => {
    expect(requestedSlot({ profile: null }, named('stage'))).toBeUndefined();
  });
});

describe('openSession', () => {
  it('explains how to create a profile that is missing', () => {
    const [slot] = named('live');
    if (!slot) throw new Error('expected a slot');

    expect(() => openSession(slot)).toThrow(AuthError);
    expect(() => openSession(slot)).toThrow(/No stored profile named "live"/);
    expect(() => openSession(slot)).toThrow(join(dir, 'cli.json'));
  });
});

describe('signInAdvice', () => {
  function advice(override: McpSession['target']['override']): string {
    return signInAdvice({
      profileName: 'stage',
      baseUrl: 'https://editor.example.test',
      token: undefined,
      refreshToken: undefined,
      orgId: undefined,
      override,
    });
  }

  it('gives the login command and says that no restart is needed', () => {
    expect(advice(undefined)).toContain(
      'seatmap login --profile stage --url https://editor.example.test',
    );
    expect(advice(undefined)).toMatch(/without a restart/);
  });

  it.each(['token', 'url'] as const)(
    'says that a server started with another %s has to be started again',
    (override) => {
      expect(advice(override)).toMatch(/start it again/);
      expect(advice(override)).not.toContain('--profile stage');
    },
  );
});

describe('describeSlots', () => {
  it('names each instance and marks production and missing profiles', () => {
    saveProfile('stage', { baseUrl: 'https://editor.example.test', token: 'access' });
    saveProfile('live', { baseUrl: 'https://editor.seatmap.pro', token: 'access' });

    expect(describeSlots([storedSlot('stage'), storedSlot('live'), storedSlot('later')])).toBe(
      'stage (https://editor.example.test), live (https://editor.seatmap.pro, production), later (no stored profile yet)',
    );
  });

  it('does not call a profile missing when the store cannot be read', () => {
    writeFileSync(join(dir, 'cli.json'), '{ not json');

    expect(describeSlots([storedSlot('stage')])).toBe('stage (the profile store cannot be read)');
  });
});
