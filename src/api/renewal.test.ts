import { describe, expect, it } from 'vitest';
import { readRenewal } from './renewal.js';

const json = (body: object): string => JSON.stringify(body);

describe('readRenewal', () => {
  it('takes the renewed session out of the answer', () => {
    expect(
      readRenewal(200, json({ success: true, token: 'access', refreshToken: 'refresh' })),
    ).toEqual({ result: 'renewed', session: { token: 'access', refreshToken: 'refresh' } });
  });

  it('does without a refresh token the instance did not send', () => {
    expect(readRenewal(200, json({ success: true, token: 'access' }))).toEqual({
      result: 'renewed',
      session: { token: 'access', refreshToken: undefined },
    });
  });

  it.each([
    [401, json({ success: false, error: 'Invalid refresh token' }), 'Invalid refresh token'],
    [200, json({ success: false, error: 'Invalid refresh token' }), 'Invalid refresh token'],
    [403, json({ status: 403, error: 'Forbidden', path: '/api/auth/refresh' }), 'Forbidden'],
    [404, json({ status: 404, error: 'Not Found', path: '/api/auth/refresh' }), 'Not Found'],
    [401, '', 'HTTP 401'],
    [403, json({ token: 'access', error: 'Forbidden' }), 'Forbidden'],
    [200, json({ success: true }), 'HTTP 200'],
    [200, json({ success: true, token: 7 }), 'HTTP 200'],
  ])('reads %i %s as a refusal', (status, text, reason) => {
    expect(readRenewal(status, text)).toEqual({ result: 'refused', reason });
  });

  it.each([
    [502, '<html>\n  <title>502 Bad Gateway</title>\n</html>'],
    [503, json({ status: 503, error: 'Service Unavailable' })],
    [500, json({ status: 500, error: 'Internal Server Error' })],
    [429, json({ error: 'Too many requests' })],
    [404, 'default backend - 404'],
    [403, '<html><title>Blocked</title></html>'],
    [200, '<!doctype html><title>Sign in</title>'],
    [200, '"access"'],
    [200, 'null'],
  ])('reads %i %s as an instance that cannot answer now', (status, text) => {
    expect(readRenewal(status, text)).toMatchObject({ result: 'unavailable' });
  });

  it('keeps the reason on one line and short', () => {
    const answer = readRenewal(502, `<html>\n  <p>${'x'.repeat(5000)}</p>`);

    expect(answer).toMatchObject({ reason: expect.stringMatching(/^HTTP 502 <html> <p>x+$/) });
    expect(JSON.stringify(answer).length).toBeLessThan(300);
  });

  it('does not repeat a successful answer it cannot read', () => {
    expect(JSON.stringify(readRenewal(200, '{"token":"cut-off-acc'))).not.toContain('cut-off');
  });
});
