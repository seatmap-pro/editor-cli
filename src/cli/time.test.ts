import { describe, expect, it } from 'vitest';
import { utcMinute } from './time.js';

describe('utcMinute', () => {
  it.each([
    ['a date with an offset', '2030-04-01T14:30:59+02:00'],
    ['milliseconds', Date.UTC(2030, 3, 1, 12, 30, 59)],
  ])('writes %s to the minute in UTC', (_, moment) => {
    expect(utcMinute(moment)).toBe('2030-04-01 12:30 UTC');
  });

  it('admits that it cannot read a date', () => {
    expect(utcMinute('soon')).toBe('an unknown date');
  });
});
