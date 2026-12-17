import { describe, expect, it } from 'vitest';
import { tokenWindow } from './tokenWindow.js';

function jwt(claims: object): string {
  const encode = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256' })}.${encode(claims)}.signature`;
}

describe('tokenWindow', () => {
  it('reads the issue and expiry times in milliseconds', () => {
    expect(tokenWindow(jwt({ iat: 1_000, exp: 8_200 }))).toEqual({
      issuedAt: 1_000_000,
      expiresAt: 8_200_000,
    });
  });

  it('reports an expiry without an issue time', () => {
    expect(tokenWindow(jwt({ exp: 50 }))).toEqual({ issuedAt: undefined, expiresAt: 50_000 });
  });

  it.each([
    ['no token', undefined],
    ['an opaque token', 'b3BhcXVl'],
    ['a payload that is not JSON', 'aaa.bbb.ccc'],
    ['a payload that is not an object', `x.${Buffer.from('7').toString('base64url')}.y`],
    ['a token without an expiry', jwt({ iat: 10 })],
    ['a non-numeric expiry', jwt({ exp: 'soon' })],
  ])('returns nothing for %s', (_label, token) => {
    expect(tokenWindow(token)).toBeUndefined();
  });
});
