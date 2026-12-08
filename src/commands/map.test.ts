import { describe, expect, it } from 'vitest';
import { bindingsFor, tallyOf } from './map.js';
import type { MappedShape, MappingStatus } from '../schema/mapping.js';

const row = (element: string, status: MappingStatus, guid?: string): MappedShape => ({
  element,
  label: '',
  section: guid ? { guid, name: guid, ga: false } : undefined,
  match: guid ? 'exact' : 'none',
  seatsInside: 0,
  sectionSeats: 0,
  otherSeats: 0,
  sectionsInside: 0,
  status,
  note: undefined,
});

const ROWS = [
  row('a', 'ok', 'g-a'),
  row('b', 'seats-only', 'g-b'),
  row('c', 'name-only', 'g-c'),
  row('d', 'check', 'g-d'),
  row('e', 'none'),
];

describe('bindingsFor', () => {
  it('writes only confirmed rows by default', () => {
    expect(bindingsFor(ROWS, false)).toEqual({ a: 'g-a' });
  });

  it('adds rows that one check confirms when loose', () => {
    expect(bindingsFor(ROWS, true)).toEqual({ a: 'g-a', b: 'g-b', c: 'g-c' });
  });
});

describe('tallyOf', () => {
  it('counts every status', () => {
    expect(tallyOf(ROWS)).toEqual({ ok: 1, 'name-only': 1, 'seats-only': 1, check: 1, none: 1 });
  });
});
