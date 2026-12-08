export type Point = readonly [number, number];
export type Ring = Point[];
export type Matrix = readonly [number, number, number, number, number, number];

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

const CURVE_STEPS = 12;
const ARC_STEP = Math.PI / 12;
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
const NUMBER_AT = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const COMMAND = /[MmLlHhVvCcSsQqTtAaZz]/;
const SEPARATOR = /[\s,]/;

export function multiply(m: Matrix, n: Matrix): Matrix {
  const [a, b, c, d, e, f] = m;
  const [g, h, i, j, k, l] = n;
  return [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f,
  ];
}

export const apply = (m: Matrix, [x, y]: Point): Point => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

export const numbersIn = (text: string | undefined): number[] =>
  (text?.match(NUMBER) ?? []).map(Number);

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

function transformFunction(name: string, n: readonly number[]): Matrix {
  const [p = 0, q, r] = n;
  switch (name) {
    case 'matrix':
      return n.length >= 6 ? [n[0]!, n[1]!, n[2]!, n[3]!, n[4]!, n[5]!] : IDENTITY;
    case 'translate':
      return [1, 0, 0, 1, p, q ?? 0];
    case 'scale':
      return [p, 0, 0, q ?? p, 0, 0];
    case 'rotate': {
      const cos = Math.cos(radians(p));
      const sin = Math.sin(radians(p));
      const rotation: Matrix = [cos, sin, -sin, cos, 0, 0];
      if (q === undefined || r === undefined) return rotation;
      return multiply(multiply([1, 0, 0, 1, q, r], rotation), [1, 0, 0, 1, -q, -r]);
    }
    case 'skewX':
      return [1, 0, Math.tan(radians(p)), 1, 0, 0];
    case 'skewY':
      return [1, Math.tan(radians(p)), 0, 1, 0, 0];
    default:
      return IDENTITY;
  }
}

export function parseTransform(value: string | undefined): Matrix {
  let result = IDENTITY;
  for (const match of (value ?? '').matchAll(
    /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g,
  )) {
    result = multiply(result, transformFunction(match[1] ?? '', numbersIn(match[2])));
  }
  return result;
}

class PathDataError extends Error {}

class PathScanner {
  private at = 0;

  constructor(private readonly d: string) {}

  private skip(): void {
    while (this.at < this.d.length && SEPARATOR.test(this.d[this.at] ?? '')) this.at += 1;
  }

  command(): string | undefined {
    this.skip();
    const next = this.d[this.at];
    if (next === undefined || !COMMAND.test(next)) return undefined;
    this.at += 1;
    return next;
  }

  hasNumber(): boolean {
    this.skip();
    return /[0-9.+-]/.test(this.d[this.at] ?? '');
  }

  number(): number {
    this.skip();
    NUMBER_AT.lastIndex = this.at;
    const match = NUMBER_AT.exec(this.d);
    if (!match) throw new PathDataError(`path data: expected a number at ${this.at}`);
    this.at += match[0].length;
    return Number(match[0]);
  }

  flag(): boolean {
    this.skip();
    const next = this.d[this.at];
    if (next !== '0' && next !== '1') {
      throw new PathDataError(`path data: expected a flag at ${this.at}`);
    }
    this.at += 1;
    return next === '1';
  }
}

const cubic = (p0: Point, p1: Point, p2: Point, p3: Point): Point[] =>
  Array.from({ length: CURVE_STEPS }, (_, index) => {
    const u = (index + 1) / CURVE_STEPS;
    const v = 1 - u;
    return [
      v * v * v * p0[0] + 3 * v * v * u * p1[0] + 3 * v * u * u * p2[0] + u * u * u * p3[0],
      v * v * v * p0[1] + 3 * v * v * u * p1[1] + 3 * v * u * u * p2[1] + u * u * u * p3[1],
    ] as const;
  });

const quadratic = (p0: Point, p1: Point, p2: Point): Point[] =>
  Array.from({ length: CURVE_STEPS }, (_, index) => {
    const u = (index + 1) / CURVE_STEPS;
    const v = 1 - u;
    return [
      v * v * p0[0] + 2 * v * u * p1[0] + u * u * p2[0],
      v * v * p0[1] + 2 * v * u * p1[1] + u * u * p2[1],
    ] as const;
  });

const vectorAngle = (ux: number, uy: number, vx: number, vy: number): number =>
  Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);

export function arcPoints(
  from: Point,
  radii: Point,
  rotation: number,
  largeArc: boolean,
  sweep: boolean,
  to: Point,
): Point[] {
  const [x1, y1] = from;
  const [x2, y2] = to;
  if (x1 === x2 && y1 === y2) return [];
  let rx = Math.abs(radii[0]);
  let ry = Math.abs(radii[1]);
  if (rx === 0 || ry === 0) return [to];
  const cos = Math.cos(radians(rotation));
  const sin = Math.sin(radians(rotation));
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const numerator = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const denominator = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const root = Math.sqrt(Math.max(0, numerator / denominator)) * (largeArc === sweep ? -1 : 1);
  const cxp = (root * rx * y1p) / ry;
  const cyp = (-root * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const start = vectorAngle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let delta = vectorAngle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  else if (sweep && delta < 0) delta += 2 * Math.PI;
  const steps = Math.max(2, Math.ceil(Math.abs(delta) / ARC_STEP));
  const points: Point[] = [];
  for (let step = 1; step < steps; step += 1) {
    const angle = start + (delta * step) / steps;
    points.push([
      cx + rx * Math.cos(angle) * cos - ry * Math.sin(angle) * sin,
      cy + rx * Math.cos(angle) * sin + ry * Math.sin(angle) * cos,
    ]);
  }
  points.push(to);
  return points;
}

const reflect = (control: Point | undefined, about: Point): Point =>
  control ? [2 * about[0] - control[0], 2 * about[1] - control[1]] : about;

export function pathRings(d: string): Ring[] {
  const scan = new PathScanner(d);
  const rings: Ring[] = [];
  let ring: Point[] = [];
  let current: Point = [0, 0];
  let start: Point = [0, 0];
  let control: Point | undefined;
  let previous = '';
  const close = (): void => {
    if (ring.length > 1) rings.push(ring);
    ring = [];
  };
  const point = (relative: boolean): Point => {
    const x = scan.number();
    const y = scan.number();
    return relative ? [current[0] + x, current[1] + y] : [x, y];
  };
  const lineTo = (to: Point): void => {
    if (ring.length === 0) ring.push(current);
    ring.push(to);
    current = to;
  };

  const readSegments = (): void => {
    for (let command = scan.command(); command !== undefined; command = scan.command()) {
      const relative = command !== command.toUpperCase();
      const kind = command.toUpperCase();
      if (kind === 'Z') {
        close();
        current = start;
        control = undefined;
        previous = 'Z';
        continue;
      }
      let first = true;
      do {
        let nextControl: Point | undefined;
        if (kind === 'M' && first) {
          close();
          current = point(relative);
          start = current;
          ring = [current];
        } else if (kind === 'M' || kind === 'L') {
          lineTo(point(relative));
        } else if (kind === 'H') {
          const x = scan.number();
          lineTo([relative ? current[0] + x : x, current[1]]);
        } else if (kind === 'V') {
          const y = scan.number();
          lineTo([current[0], relative ? current[1] + y : y]);
        } else if (kind === 'C' || kind === 'S') {
          const c1 =
            kind === 'C'
              ? point(relative)
              : reflect(previous === 'C' || previous === 'S' ? control : undefined, current);
          const c2 = point(relative);
          const to = point(relative);
          const from = current;
          if (ring.length === 0) ring.push(from);
          ring.push(...cubic(from, c1, c2, to));
          current = to;
          nextControl = c2;
        } else if (kind === 'Q' || kind === 'T') {
          const c1 =
            kind === 'Q'
              ? point(relative)
              : reflect(previous === 'Q' || previous === 'T' ? control : undefined, current);
          const to = point(relative);
          const from = current;
          if (ring.length === 0) ring.push(from);
          ring.push(...quadratic(from, c1, to));
          current = to;
          nextControl = c1;
        } else if (kind === 'A') {
          const radii: Point = [scan.number(), scan.number()];
          const rotation = scan.number();
          const largeArc = scan.flag();
          const sweep = scan.flag();
          const to = point(relative);
          const from = current;
          if (ring.length === 0) ring.push(from);
          ring.push(...arcPoints(from, radii, rotation, largeArc, sweep, to));
          current = to;
        }
        control = nextControl;
        previous = kind;
        first = false;
      } while (scan.hasNumber());
    }
  };

  try {
    readSegments();
  } catch (error) {
    if (!(error instanceof PathDataError)) throw error;
  }
  close();
  return rings;
}

export function pointsRing(points: string | undefined): Ring {
  const values = numbersIn(points);
  const ring: Point[] = [];
  for (let index = 0; index + 1 < values.length; index += 2) {
    ring.push([values[index]!, values[index + 1]!]);
  }
  return ring;
}

export function rectRing(x: number, y: number, width: number, height: number): Ring {
  return [
    [x, y],
    [x + width, y],
    [x + width, y + height],
    [x, y + height],
  ];
}

export function boundsOf(rings: readonly Ring[]): Bounds | undefined {
  let bounds: Bounds | undefined;
  for (const ring of rings) {
    for (const [x, y] of ring) {
      bounds = bounds
        ? {
            minX: Math.min(bounds.minX, x),
            minY: Math.min(bounds.minY, y),
            maxX: Math.max(bounds.maxX, x),
            maxY: Math.max(bounds.maxY, y),
          }
        : { minX: x, minY: y, maxX: x, maxY: y };
    }
  }
  return bounds;
}

export const inBounds = (bounds: Bounds, [x, y]: Point): boolean =>
  x >= bounds.minX && x <= bounds.maxX && y >= bounds.minY && y <= bounds.maxY;

export function insideRings(rings: readonly Ring[], [x, y]: Point): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let index = 0, last = ring.length - 1; index < ring.length; last = index, index += 1) {
      const [xi, yi] = ring[index]!;
      const [xj, yj] = ring[last]!;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}
