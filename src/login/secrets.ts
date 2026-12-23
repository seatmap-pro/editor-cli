import { createHash, randomBytes } from 'node:crypto';

const SECRET_BYTES = 32;

export interface SignInSecrets {
  state: string;
  codeVerifier: string;
  codeChallenge: string;
}

export function challengeOf(codeVerifier: string): string {
  return createHash('sha256').update(codeVerifier).digest('base64url');
}

export function createSignInSecrets(): SignInSecrets {
  const codeVerifier = randomBytes(SECRET_BYTES).toString('base64url');
  return {
    state: randomBytes(SECRET_BYTES).toString('base64url'),
    codeVerifier,
    codeChallenge: challengeOf(codeVerifier),
  };
}
