import { afterEach, describe, expect, it } from 'vitest';
import type { ApiClient, RefreshResult } from '../api/client.js';
import type { PersonalTokenDetails } from '../config/profiles.js';
import { renewalDueAt, startKeepAlive } from './keepAlive.js';
import type { KeepAlive } from './keepAlive.js';
import type { ProfileSlot } from './sessions.js';

const MINUTE = 60_000;
const ISSUED_AT = Date.UTC(2030, 0, 1, 12, 0, 0);
const TWO_HOURS = 120 * MINUTE;

function jwt(issuedAt: number, lifetime: number, label = 'a'): string {
  const encode = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { iat: issuedAt / 1000, exp: (issuedAt + lifetime) / 1000, jti: label };
  return `${encode({ alg: 'HS256' })}.${encode(claims)}.signature`;
}

interface Harness {
  slot: ProfileSlot;
  attempts: string[];
  notices: string[];
  clock: { now: number };
  session: {
    refreshToken: string | undefined;
    personalToken?: PersonalTokenDetails;
    outcomes: Array<RefreshResult | Error>;
    renewedAs?: string;
  };
}

function harness(refreshToken: string | undefined): Harness {
  const attempts: string[] = [];
  const session: Harness['session'] = { refreshToken, outcomes: [] };
  const clock = { now: ISSUED_AT };

  const client = {
    freshestRefreshToken: () => session.refreshToken,
    personalToken: () => session.personalToken,
    refreshSession: async (): Promise<RefreshResult> => {
      attempts.push(session.refreshToken ?? '');
      const outcome = session.outcomes.shift() ?? 'renewed';
      if (outcome instanceof Error) throw outcome;
      if (outcome === 'renewed') {
        session.refreshToken = session.renewedAs ?? jwt(clock.now, TWO_HOURS, 'renewed');
      }
      return outcome;
    },
  } as unknown as ApiClient;

  const slot: ProfileSlot = {
    name: 'stage',
    session: () => ({
      client,
      target: {
        profileName: 'stage',
        baseUrl: 'https://editor.example.test',
        token: undefined,
        refreshToken: undefined,
        orgId: undefined,
      },
    }),
  };

  return { slot, attempts, notices: [], clock, session };
}

let running: KeepAlive | undefined;

function start(setup: Harness): KeepAlive {
  running = startKeepAlive([setup.slot], {
    intervalMs: 24 * 60 * MINUTE,
    now: () => setup.clock.now,
    notify: (message) => setup.notices.push(message),
  });
  return running;
}

afterEach(() => {
  running?.stop();
  running = undefined;
});

describe('renewalDueAt', () => {
  it('is a quarter of the way through the lifetime of the token', () => {
    expect(renewalDueAt(jwt(ISSUED_AT, TWO_HOURS), undefined)).toBe(ISSUED_AT + 30 * MINUTE);
  });

  it('is immediate for a token that cannot be read and was never renewed', () => {
    expect(renewalDueAt('opaque', undefined)).toBe(0);
  });

  it('is a fixed interval after the last renewal of a token that cannot be read', () => {
    expect(renewalDueAt('opaque', ISSUED_AT)).toBe(ISSUED_AT + 15 * MINUTE);
  });

  it('waits a quarter of the lifetime again after a renewal that did not move the token on', () => {
    const renewedAt = ISSUED_AT + 40 * MINUTE;
    expect(renewalDueAt(jwt(ISSUED_AT, TWO_HOURS), renewedAt)).toBe(renewedAt + 30 * MINUTE);
  });

  it('follows a token that was issued after the last renewal', () => {
    const signedInAt = ISSUED_AT + 10 * MINUTE;
    expect(renewalDueAt(jwt(signedInAt, TWO_HOURS), ISSUED_AT)).toBe(signedInAt + 30 * MINUTE);
  });
});

describe('startKeepAlive', () => {
  it('leaves a fresh session alone', async () => {
    const setup = harness(jwt(ISSUED_AT, TWO_HOURS));
    setup.clock.now = ISSUED_AT + 29 * MINUTE;

    await start(setup).check();

    expect(setup.attempts).toEqual([]);
  });

  it('renews a session that is a quarter through its lifetime', async () => {
    const setup = harness(jwt(ISSUED_AT, TWO_HOURS));
    setup.clock.now = ISSUED_AT + 31 * MINUTE;

    await start(setup).check();

    expect(setup.attempts).toHaveLength(1);
  });

  it('has nothing to do for a personal access token, which no renewal extends', async () => {
    const setup = harness('opaque');
    setup.session.personalToken = {
      id: 12,
      name: 'laptop',
      expiresAt: new Date(ISSUED_AT + TWO_HOURS).toISOString(),
    };
    setup.clock.now = ISSUED_AT + 119 * MINUTE;

    await start(setup).check();

    expect(setup.attempts).toEqual([]);
  });

  it('takes over again when an ordinary session replaces the personal access token', async () => {
    const setup = harness('opaque');
    setup.session.personalToken = {
      id: 12,
      name: 'laptop',
      expiresAt: new Date(ISSUED_AT + TWO_HOURS).toISOString(),
    };
    const keepAlive = start(setup);
    await keepAlive.check();

    setup.session.personalToken = undefined;
    setup.session.refreshToken = jwt(ISSUED_AT, TWO_HOURS);
    setup.clock.now = ISSUED_AT + 31 * MINUTE;
    await keepAlive.check();

    expect(setup.attempts).toHaveLength(1);
  });

  it('renews again only once the renewed session is due', async () => {
    const setup = harness(jwt(ISSUED_AT, TWO_HOURS));
    setup.clock.now = ISSUED_AT + 31 * MINUTE;
    const keepAlive = start(setup);
    await keepAlive.check();

    setup.clock.now += 29 * MINUTE;
    await keepAlive.check();
    expect(setup.attempts).toHaveLength(1);

    setup.clock.now += 2 * MINUTE;
    await keepAlive.check();
    expect(setup.attempts).toHaveLength(2);
  });

  it('spaces the renewals of a token that cannot be read', async () => {
    const setup = harness('opaque');
    setup.session.renewedAs = 'opaque';
    const keepAlive = start(setup);
    await keepAlive.check();
    expect(setup.attempts).toHaveLength(1);

    setup.clock.now += 14 * MINUTE;
    await keepAlive.check();
    expect(setup.attempts).toHaveLength(1);

    setup.clock.now += 2 * MINUTE;
    await keepAlive.check();
    expect(setup.attempts).toHaveLength(2);
  });

  it('does nothing for a profile that is not signed in', async () => {
    const setup = harness(undefined);

    await start(setup).check();

    expect(setup.attempts).toEqual([]);
    expect(setup.notices).toEqual([]);
  });

  it('reports an ended session once and stops trying its token', async () => {
    const setup = harness(jwt(ISSUED_AT, TWO_HOURS));
    setup.session.outcomes.push('refused');
    setup.clock.now = ISSUED_AT + 3 * TWO_HOURS;
    const keepAlive = start(setup);

    await keepAlive.check();
    await keepAlive.check();

    expect(setup.attempts).toHaveLength(1);
    expect(setup.notices).toEqual([
      'The session of profile "stage" has ended. Sign in again with: seatmap login --profile stage --url https://editor.example.test',
    ]);
  });

  it('resumes once a new sign-in replaces the refused token', async () => {
    const setup = harness(jwt(ISSUED_AT, TWO_HOURS));
    setup.session.outcomes.push('refused');
    setup.clock.now = ISSUED_AT + 3 * TWO_HOURS;
    const keepAlive = start(setup);
    await keepAlive.check();

    setup.session.refreshToken = jwt(setup.clock.now, TWO_HOURS, 'signed in again');
    setup.clock.now += 31 * MINUTE;
    await keepAlive.check();

    expect(setup.attempts).toHaveLength(2);
  });

  it('tries again after the instance was unavailable', async () => {
    const setup = harness(jwt(ISSUED_AT, TWO_HOURS));
    setup.session.outcomes.push('unavailable', new Error('fetch failed'));
    setup.clock.now = ISSUED_AT + 31 * MINUTE;
    const keepAlive = start(setup);

    await keepAlive.check();
    await keepAlive.check();
    await keepAlive.check();

    expect(setup.attempts).toHaveLength(3);
    expect(setup.notices).toEqual([]);
  });

  it('keeps the other profiles alive when one of them throws', async () => {
    const setup = harness(jwt(ISSUED_AT, TWO_HOURS));
    setup.clock.now = ISSUED_AT + 31 * MINUTE;
    const broken: ProfileSlot = {
      name: 'broken',
      session: () => {
        throw new Error('unreadable profile store');
      },
    };

    running = startKeepAlive([broken, setup.slot], {
      intervalMs: 24 * 60 * MINUTE,
      now: () => setup.clock.now,
      notify: (message) => setup.notices.push(message),
    });
    await running.check();

    expect(setup.attempts).toHaveLength(1);
  });
});
