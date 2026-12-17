import type { PersonalTokenDetails, Profile, StoredPersonalToken } from '../config/profiles.js';
import { jsonObject, textField } from './answer.js';
import { tokenWindow } from './tokenWindow.js';

export const PERSONAL_TOKENS_PATH = '/api/auth/tokens';

function moment(text: string): number | undefined {
  const at = Date.parse(text);
  return Number.isNaN(at) ? undefined : at;
}

export function readIssuedToken(text: string): StoredPersonalToken | undefined {
  const answer = jsonObject(text);
  const id = answer?.['id'];
  const name = textField(answer, 'name');
  const expiresAt = textField(answer, 'expiresAt');
  const secret = textField(answer, 'token');
  if (typeof id !== 'number' || name === undefined || secret === undefined) return undefined;
  if (expiresAt === undefined || moment(expiresAt) === undefined) return undefined;
  return { id, name, expiresAt, secret };
}

export function withoutSecret(token: StoredPersonalToken): PersonalTokenDetails {
  return { id: token.id, name: token.name, expiresAt: token.expiresAt };
}

function heldBy(stored: Profile | undefined, secret: string): StoredPersonalToken | undefined {
  return stored?.personalToken?.secret === secret ? stored.personalToken : undefined;
}

export function heldPersonalToken(
  refreshToken: string | undefined,
  stored: Profile | undefined,
): PersonalTokenDetails | undefined {
  const held = refreshToken === undefined ? undefined : heldBy(stored, refreshToken);
  return held === undefined ? undefined : withoutSecret(held);
}

export function refreshTokenExpiry(
  refreshToken: string,
  stored: Profile | undefined,
): number | undefined {
  const held = heldBy(stored, refreshToken);
  return held === undefined ? tokenWindow(refreshToken)?.expiresAt : moment(held.expiresAt);
}
