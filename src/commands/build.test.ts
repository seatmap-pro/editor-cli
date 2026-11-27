import { describe, expect, it } from 'vitest';
import { replacePayload } from './build.js';
import { compileSpec } from '../schema/compile.js';
import { parseSpec } from '../schema/spec.js';
import type { SeatmapDTO } from '../api/types.js';

const SVG = '<svg viewBox="0 0 10 10"></svg>';

function compiled(underlaySvg?: string): SeatmapDTO {
  return compileSpec(
    parseSpec({
      schema: { name: 'Main' },
      sections: [{ name: 'Stalls', rows: 1, seatsPerRow: 2 }],
      ...(underlaySvg ? { underlay: { svg: underlaySvg } } : {}),
    }),
  ).seatmap;
}

describe('replacePayload', () => {
  it('removes the stored underlay when the spec has none', () => {
    const payload = replacePayload(compiled(SVG), compiled());

    expect(payload.removeVectorBackground).toBe(true);
    expect(payload.vectorBackground).toBeUndefined();
  });

  it('replaces the stored underlay with the spec underlay', () => {
    const spec = compiled('<svg viewBox="0 0 20 20"></svg>');
    const payload = replacePayload(compiled(SVG), spec);

    expect(payload.removeVectorBackground).toBe(false);
    expect(payload.vectorBackground).toBe(spec.vectorBackground);
  });

  it('does not remove an underlay the schema does not have', () => {
    expect(replacePayload(compiled(), compiled()).removeVectorBackground).toBe(false);
  });

  it('marks the existing seats and sections for removal ahead of the spec ones', () => {
    const current = compiled();
    const spec = compiled();
    const payload = replacePayload(current, spec);

    expect(payload.seats).toEqual([
      ...current.seats.map((seat) => ({ ...seat, toRemove: true })),
      ...spec.seats,
    ]);
    expect(payload.sectors).toEqual([
      ...current.sectors.map((sector) => ({ ...sector, toRemove: true })),
      ...spec.sectors,
    ]);
    expect(payload.rows).toBe(spec.rows);
  });
});
