import { hostname } from 'node:os';
import type { ApiClient } from '../api/client.js';
import { failureReason } from '../api/answer.js';
import { ApiError, UsageError, leavesWriteUnconfirmed } from '../cli/errors.js';
import { boolOption, numberOption } from '../cli/args.js';
import type { OptionValues } from '../cli/args.js';
import { dim, info, warn } from '../cli/output.js';
import { utcMinute } from '../cli/time.js';
import type { StoredPersonalToken } from '../config/profiles.js';
import { listTokensCommand, signOutCommand } from '../config/signIn.js';

const LONGEST_NAME = 100;
const ORDINARY_SESSION =
  'The sign-in ends once it goes unused for longer than the instance allows.';

export const TOKEN_OPTIONS = {
  'no-token': { type: 'boolean' as const },
  'token-days': { type: 'string' as const },
};

export interface TokenRequest {
  days: number | undefined;
}

export type TokenSignIn =
  | { outcome: 'token'; token: StoredPersonalToken }
  | { outcome: 'not-requested' }
  | { outcome: 'not-offered' }
  | { outcome: 'at-limit' | 'failed'; reason: string };

export function tokenRequest(values: OptionValues): TokenRequest | undefined {
  const days = numberOption(values, 'token-days');
  if (days !== undefined && (!Number.isInteger(days) || days < 1)) {
    throw new UsageError('--token-days expects a whole number of days, 1 or more.');
  }
  if (!boolOption(values, 'no-token')) return { days };
  if (days !== undefined) {
    throw new UsageError('--no-token and --token-days cannot be combined.');
  }
  return undefined;
}

export function tokenName(profile: string, computer: string = hostname()): string {
  return `seatmap CLI on ${computer} (${profile})`
    .slice(0, LONGEST_NAME)
    .replace(/[\p{Cc}\p{Cs}]+/gu, ' ')
    .trim();
}

export async function signInWithToken(
  client: ApiClient,
  profile: string,
  request: TokenRequest | undefined,
): Promise<TokenSignIn> {
  if (request === undefined) return { outcome: 'not-requested' };
  try {
    const token = await client.signInWithPersonalToken(tokenName(profile), request.days);
    return { outcome: 'token', token };
  } catch (error) {
    const status = error instanceof ApiError ? error.status : undefined;
    if (status === 404) return { outcome: 'not-offered' };

    const reason = failureReason(error);
    if (status === 400 && request.days !== undefined) throw new UsageError(reason);
    const list = `"${listTokensCommand(profile)}" lists them.`;
    if (status === 409) return { outcome: 'at-limit', reason: `${reason} ${list}` };
    return {
      outcome: 'failed',
      reason: leavesWriteUnconfirmed(error)
        ? `${reason}\nThe instance may hold a new token all the same. ${list}`
        : reason,
    };
  }
}

export function reportTokenSignIn(signIn: TokenSignIn, profile: string): void {
  switch (signIn.outcome) {
    case 'token':
      info(
        dim(
          `Signed in until ${utcMinute(signIn.token.expiresAt)} with the personal access token "${signIn.token.name}". ` +
            `"${signOutCommand(profile)}" revokes it.`,
        ),
      );
      return;
    case 'not-requested':
      return;
    case 'not-offered':
      info(dim(`This instance does not offer personal access tokens. ${ORDINARY_SESSION}`));
      return;
    case 'at-limit':
    case 'failed':
      warn(`Signed in without a personal access token: ${signIn.reason}\n${ORDINARY_SESSION}`);
  }
}
