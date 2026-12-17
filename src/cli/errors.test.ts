import { describe, expect, it } from 'vitest';
import {
  ApiError,
  AuthError,
  CliError,
  EXIT_FAILURE,
  IndeterminateError,
  RefusedError,
  RenewalError,
  UsageError,
  leavesWriteUnconfirmed,
} from './errors.js';

describe('RenewalError', () => {
  it('is a plain failure that does not send the user to sign in', () => {
    const error = new RenewalError('Could not renew the session.');

    expect(error).not.toBeInstanceOf(AuthError);
    expect(error.exitCode).toBe(EXIT_FAILURE);
    expect(error.hint).toMatch(/Try again/);
  });
});

describe('leavesWriteUnconfirmed', () => {
  it.each([
    new AuthError('rejected'),
    new RenewalError('not renewed'),
    new RefusedError('refused'),
    new UsageError('wrong usage'),
    new ApiError('PUT', '/api/seatmap/5/', 400, ''),
  ])('is false after $name, which the editor never applied', (error) => {
    expect(leavesWriteUnconfirmed(error)).toBe(false);
  });

  it.each([
    new IndeterminateError('no answer'),
    new CliError('connection lost'),
    new ApiError('PUT', '/api/seatmap/5/', 504, ''),
  ])('is true after $name with "$message"', (error) => {
    expect(leavesWriteUnconfirmed(error)).toBe(true);
  });
});
