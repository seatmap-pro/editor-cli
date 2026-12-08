import { describe, expect, it } from 'vitest';
import {
  apply,
  arcPoints,
  boundsOf,
  insideRings,
  parseTransform,
  pathRings,
  pointsRing,
  rectRing,
} from './svgGeometry.js';
import type { Point } from './svgGeometry.js';

const expectPoint = (actual: Point | undefined, expected: Point): void => {
  expect(actual).toBeDefined();
  expect(actual![0]).toBeCloseTo(expected[0], 6);
  expect(actual![1]).toBeCloseTo(expected[1], 6);
};

describe('parseTransform', () => {
  it('applies a transform list from right to left', () => {
    expectPoint(apply(parseTransform('translate(10 20) scale(2)'), [1, 1]), [12, 22]);
  });

  it('rotates about a given centre', () => {
    expectPoint(apply(parseTransform('rotate(90 10 10)'), [20, 10]), [10, 20]);
  });

  it('reads a comma-separated matrix', () => {
    expectPoint(apply(parseTransform('matrix(1,0,0,-1,5,5)'), [1, 2]), [6, 3]);
  });

  it('leaves points alone without a transform', () => {
    expectPoint(apply(parseTransform(undefined), [3, 4]), [3, 4]);
  });
});

describe('pathRings', () => {
  it('reads absolute and relative lines and closes the ring', () => {
    expect(pathRings('M0 0H10V10h-10z')).toEqual([
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
    ]);
  });

  it('treats pairs after a move as lines and starts a ring per move', () => {
    const rings = pathRings('M0 0 10 0 10 10Z m20 0 l5 0 0 5z');
    expect(rings).toHaveLength(2);
    expect(rings[1]?.[0]).toEqual([20, 0]);
  });

  it('ends cubic, smooth and quadratic curves at their end points', () => {
    const [ring] = pathRings('M0 0C0 10 10 10 10 0S20 -10 20 0Q25 5 30 0T40 0');
    expectPoint(ring?.at(-1), [40, 0]);
  });

  it('reads arc flags written without separators', () => {
    const [ring] = pathRings('M0 10a10 10 0 0010 10');
    expectPoint(ring?.at(-1), [10, 20]);
  });

  it('keeps the segments before malformed data, as a browser draws them', () => {
    expect(pathRings('M0 0 L10 0 L10 10 L')).toEqual([
      [
        [0, 0],
        [10, 0],
        [10, 10],
      ],
    ]);
    expect(pathRings('M0 0H10A5 5 0 2 1 20 0')).toEqual([
      [
        [0, 0],
        [10, 0],
      ],
    ]);
    expect(pathRings('M0 0 10')).toEqual([]);
  });
});

describe('arcPoints', () => {
  it('stays on the circle of a quarter arc', () => {
    const points = arcPoints([10, 0], [10, 10], 0, false, true, [0, 10]);
    expect(points.length).toBeGreaterThan(2);
    for (const [x, y] of points) expect(Math.hypot(x, y)).toBeCloseTo(10, 6);
  });
});

describe('insideRings', () => {
  it('counts a hole as outside', () => {
    const rings = [rectRing(0, 0, 10, 10), rectRing(3, 3, 4, 4)];
    expect(insideRings(rings, [1, 1])).toBe(true);
    expect(insideRings(rings, [5, 5])).toBe(false);
    expect(insideRings(rings, [11, 5])).toBe(false);
  });
});

describe('pointsRing and boundsOf', () => {
  it('reads point lists and measures them', () => {
    const ring = pointsRing('0,0 10,0 10,5');
    expect(ring).toEqual([
      [0, 0],
      [10, 0],
      [10, 5],
    ]);
    expect(boundsOf([ring])).toEqual({ minX: 0, minY: 0, maxX: 10, maxY: 5 });
    expect(boundsOf([])).toBeUndefined();
  });
});
