import { tokenWindow } from '../api/tokenWindow.js';
import { warn } from '../cli/output.js';
import { signInCommand } from '../config/signIn.js';
import type { ProfileSlot } from './sessions.js';

const CHECK_INTERVAL_MS = 60_000;
const RENEW_AFTER_FRACTION = 0.25;
const OPAQUE_TOKEN_RENEW_INTERVAL_MS = 15 * 60_000;

export function renewalDueAt(refreshToken: string, lastRenewedAt: number | undefined): number {
  const window = tokenWindow(refreshToken);
  if (window?.issuedAt !== undefined && window.expiresAt > window.issuedAt) {
    const wait = (window.expiresAt - window.issuedAt) * RENEW_AFTER_FRACTION;
    return Math.max(window.issuedAt, lastRenewedAt ?? 0) + wait;
  }
  return lastRenewedAt === undefined ? 0 : lastRenewedAt + OPAQUE_TOKEN_RENEW_INTERVAL_MS;
}

export interface KeepAliveOptions {
  intervalMs?: number;
  now?: () => number;
  notify?: (message: string) => void;
}

export interface KeepAlive {
  check(): Promise<void>;
  stop(): void;
}

interface SlotState {
  renewedAt?: number;
  refused?: string;
}

export function startKeepAlive(
  slots: readonly ProfileSlot[],
  options: KeepAliveOptions = {},
): KeepAlive {
  const now = options.now ?? Date.now;
  const notify = options.notify ?? warn;
  const states = new Map<string, SlotState>();
  let running: Promise<void> | undefined;

  const stateOf = (slot: ProfileSlot): SlotState => {
    const known = states.get(slot.name);
    if (known !== undefined) return known;
    const fresh: SlotState = {};
    states.set(slot.name, fresh);
    return fresh;
  };

  const renew = async (slot: ProfileSlot): Promise<void> => {
    const session = slot.session();
    const refreshToken = session?.client.freshestRefreshToken();
    if (session === undefined || refreshToken === undefined) return;
    if (session.client.personalToken() !== undefined) return;

    const state = stateOf(slot);
    if (state.refused === refreshToken) return;
    if (now() < renewalDueAt(refreshToken, state.renewedAt)) return;

    const result = await session.client.refreshSession();
    if (result === 'renewed') {
      state.renewedAt = now();
      state.refused = undefined;
    }
    if (result === 'refused') {
      state.refused = refreshToken;
      notify(
        `The session of profile "${slot.name}" has ended. Sign in again with: ` +
          signInCommand(slot.name, session.target.baseUrl),
      );
    }
  };

  const check = (): Promise<void> => {
    running ??= Promise.all(slots.map((slot) => renew(slot).catch(() => undefined)))
      .then(() => undefined)
      .finally(() => {
        running = undefined;
      });
    return running;
  };

  const timer = setInterval(() => void check(), options.intervalMs ?? CHECK_INTERVAL_MS);
  timer.unref();
  void check();

  return { check, stop: () => clearInterval(timer) };
}
