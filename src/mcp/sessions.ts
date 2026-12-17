import type { ApiClient } from '../api/client.js';
import { clientFor } from '../api/targetClient.js';
import { AuthError } from '../cli/errors.js';
import { isProductionTarget } from '../config/guards.js';
import { configPath, getProfile, normalizeBaseUrl } from '../config/profiles.js';
import type { Profile, ResolvedTarget } from '../config/profiles.js';
import { overrideHint, signInCommand } from '../config/signIn.js';
import { INVALID_PARAMS, RpcError } from './protocol.js';

export interface McpSession {
  client: ApiClient;
  target: ResolvedTarget;
}

export interface ProfileSlot {
  readonly name: string;
  session(): McpSession | undefined;
}

export function fixedSlot(session: McpSession): ProfileSlot {
  return { name: session.target.profileName, session: () => session };
}

function openStored(name: string, stored: Profile): McpSession {
  const target: ResolvedTarget = {
    profileName: name,
    baseUrl: normalizeBaseUrl(stored.baseUrl),
    token: stored.token,
    refreshToken: stored.refreshToken,
    orgId: stored.orgId,
  };
  return { target, client: clientFor(target) };
}

function sameInstance({ target }: McpSession, stored: Profile): boolean {
  return target.baseUrl === normalizeBaseUrl(stored.baseUrl) && target.orgId === stored.orgId;
}

function holdsStoredTokens({ client }: McpSession, stored: Profile): boolean {
  return client.accessToken === stored.token && client.sessionRefreshToken === stored.refreshToken;
}

export function storedSlot(name: string): ProfileSlot {
  let current: McpSession | undefined;
  let lastStored: Profile | undefined;

  const signedInAgain = (session: McpSession, stored: Profile): boolean =>
    (stored.token !== lastStored?.token || stored.refreshToken !== lastStored?.refreshToken) &&
    !holdsStoredTokens(session, stored);

  return {
    name,
    session: () => {
      const stored = getProfile(name);
      if (stored === undefined) {
        current = undefined;
      } else if (
        current === undefined ||
        !sameInstance(current, stored) ||
        signedInAgain(current, stored)
      ) {
        current = openStored(name, stored);
      }
      lastStored = stored;
      return current;
    },
  };
}

function signInFromTerminal(profile: string, baseUrl: string | undefined): string {
  return (
    `Sign in from a terminal with: ${signInCommand(profile, baseUrl)}\n` +
    'Then call the tool again. The server picks up the new session without a restart.'
  );
}

export function signInAdvice(target: ResolvedTarget): string {
  const hint = overrideHint(target);
  return hint === undefined
    ? signInFromTerminal(target.profileName, target.baseUrl)
    : `${hint}\nThe server settles its target when it starts, so start it again afterwards.`;
}

function describeSlot(slot: ProfileSlot): string {
  let target: ResolvedTarget | undefined;
  try {
    target = slot.session()?.target;
  } catch {
    return `${slot.name} (the profile store cannot be read)`;
  }
  if (target === undefined) return `${slot.name} (no stored profile yet)`;
  return isProductionTarget(target.baseUrl)
    ? `${slot.name} (${target.baseUrl}, production)`
    : `${slot.name} (${target.baseUrl})`;
}

export function describeSlots(slots: readonly ProfileSlot[]): string {
  return slots.map(describeSlot).join(', ');
}

function slotNames(slots: readonly ProfileSlot[]): string {
  return slots.map((slot) => slot.name).join(', ');
}

export function requestedSlot(
  args: Record<string, unknown>,
  slots: readonly ProfileSlot[],
): ProfileSlot | undefined {
  const requested = args['profile'];
  if (requested === undefined || requested === null) return undefined;
  if (typeof requested !== 'string' || requested.length === 0) {
    throw new RpcError(INVALID_PARAMS, '"profile" must be the name of a served profile');
  }

  const slot = slots.find((candidate) => candidate.name === requested);
  if (slot === undefined) {
    throw new RpcError(
      INVALID_PARAMS,
      `This server does not serve a profile named "${requested}". It serves: ${slotNames(slots)}.`,
    );
  }
  return slot;
}

export function selectedSlot(
  args: Record<string, unknown>,
  slots: readonly ProfileSlot[],
): ProfileSlot {
  const requested = requestedSlot(args, slots);
  if (requested !== undefined) return requested;

  const [only, ...others] = slots;
  if (only !== undefined && others.length === 0) return only;

  throw new RpcError(
    INVALID_PARAMS,
    `"profile" is required because this server is connected to several editor instances: ${slotNames(slots)}. ` +
      'Name the one the user means, and ask when that is not clear.',
  );
}

export function missingProfile(name: string): string {
  return `No stored profile named "${name}" in ${configPath()}.`;
}

export function openSession(slot: ProfileSlot): McpSession {
  const session = slot.session();
  if (session === undefined) {
    throw new AuthError(missingProfile(slot.name), signInFromTerminal(slot.name, undefined));
  }
  return session;
}
