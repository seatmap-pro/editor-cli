import { describe, expect, it } from 'vitest';
import { challengeOf, createSignInSecrets } from './secrets.js';

const URL_SAFE_43 = /^[A-Za-z0-9_-]{43}$/;

describe('createSignInSecrets', () => {
  it('gives every sign-in secrets of its own that fit a link', () => {
    const first = createSignInSecrets();
    const second = createSignInSecrets();

    for (const value of Object.values(first)) expect(value).toMatch(URL_SAFE_43);
    expect(new Set([...Object.values(first), ...Object.values(second)]).size).toBe(6);
    expect(first.codeChallenge).toBe(challengeOf(first.codeVerifier));
  });

  it('derives the challenge as RFC 7636 defines it', () => {
    expect(challengeOf('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });
});
