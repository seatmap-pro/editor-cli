import { UsageError } from '../cli/errors.js';
import {
  IDENTITY,
  apply,
  boundsOf,
  multiply,
  numbersIn,
  parseTransform,
  pathRings,
  pointsRing,
  rectRing,
} from './svgGeometry.js';
import type { Bounds, Matrix, Point, Ring } from './svgGeometry.js';
import { UNDERLAY_GROUP_ID } from './underlay.js';
import { attributeOf, childElements, decodeXml, findById, localName, parseXml } from './xml.js';
import type { XmlElement } from './xml.js';

const BINDABLE_SHAPES = new Set(['rect', 'polyline', 'path', 'polygon']);
const NOT_RENDERED = new Set([
  'defs',
  'clipPath',
  'mask',
  'symbol',
  'pattern',
  'marker',
  'metadata',
  'style',
  'script',
  'linearGradient',
  'radialGradient',
  'filter',
]);
const NAME_ATTRIBUTES = ['data-name', 'inkscape:label', 'aria-label'];
const DEFAULT_FONT_SIZE = 16;
const GLYPH_WIDTH = 0.55;
const BASELINE_TO_MIDDLE = 0.35;
const CDATA = /^<!\[CDATA\[([\s\S]*)\]\]>$/;
const FONT_SIZE =
  /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|pt|pc|in|cm|mm|q|em|ex|rem|%)?\s*$/i;
const PIXELS_PER_UNIT: Record<string, number> = {
  px: 1,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6,
  rem: DEFAULT_FONT_SIZE,
};
const PARENT_SIZE_PER_UNIT: Record<string, number> = { em: 1, ex: 0.5, '%': 0.01 };

export interface ArtworkShape {
  element: string;
  rings: Ring[];
  bounds: Bounds;
  names: string[];
  layer: XmlElement | undefined;
}

export interface ArtworkLabel {
  text: string;
  anchor: Point;
  centre: Point;
}

export interface Artwork {
  shapes: ArtworkShape[];
  labels: ArtworkLabel[];
  shapesWithoutId: number;
}

export const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

const firstNumber = (node: XmlElement, name: string): number | undefined =>
  numbersIn(attributeOf(node, name))[0];

function rawText(text: string): string {
  if (!text.startsWith('<')) return decodeXml(text);
  return CDATA.exec(text)?.[1] ?? '';
}

function textOf(node: XmlElement): string {
  let lineY = firstNumber(node, 'y');
  return node.children
    .map((child) => {
      if (child.kind !== 'element') return rawText(child.text);
      if (localName(child) === 'title') return '';
      const y = firstNumber(child, 'y');
      const newLine = (y !== undefined && y !== lineY) || (firstNumber(child, 'dy') ?? 0) !== 0;
      lineY = y ?? lineY;
      return newLine ? ` ${textOf(child)}` : textOf(child);
    })
    .join('');
}

function styleProperty(node: XmlElement, property: string): string | undefined {
  const style = attributeOf(node, 'style');
  if (!style) return undefined;
  for (const declaration of style.split(';')) {
    const [name, ...value] = declaration.split(':');
    if (name?.trim().toLowerCase() === property) return value.join(':').trim();
  }
  return undefined;
}

function inherited(node: XmlElement, property: string): string | undefined {
  for (let at: XmlElement | undefined = node; at; at = at.parent) {
    const value = styleProperty(at, property) ?? attributeOf(at, property);
    if (value !== undefined && value !== 'inherit') return value;
  }
  return undefined;
}

function fontSizeOf(node: XmlElement | undefined): number {
  for (let at = node; at; at = at.parent) {
    const value = styleProperty(at, 'font-size') ?? attributeOf(at, 'font-size');
    const match = value === undefined ? null : FONT_SIZE.exec(value);
    if (!match) continue;
    const size = Number(match[1]);
    const unit = (match[2] ?? 'px').toLowerCase();
    const relative = PARENT_SIZE_PER_UNIT[unit];
    return relative === undefined
      ? size * (PIXELS_PER_UNIT[unit] ?? 1)
      : size * relative * fontSizeOf(at.parent);
  }
  return DEFAULT_FONT_SIZE;
}

const alignmentShare = (align: string, mid: string, max: string): number =>
  align.includes(mid) ? 0.5 : align.includes(max) ? 1 : 0;

function nestedSvgMatrix(node: XmlElement): Matrix {
  const at: Matrix = [1, 0, 0, 1, firstNumber(node, 'x') ?? 0, firstNumber(node, 'y') ?? 0];
  const [x = 0, y = 0, viewWidth = 0, viewHeight = 0] = numbersIn(attributeOf(node, 'viewBox'));
  if (viewWidth === 0 || viewHeight === 0) return at;
  const width = firstNumber(node, 'width') || viewWidth;
  const height = firstNumber(node, 'height') || viewHeight;
  const [align = 'xMidYMid', fit = 'meet'] = (attributeOf(node, 'preserveAspectRatio') ?? '')
    .split(/\s+/)
    .filter(Boolean);
  if (align === 'none') {
    const scaleX = width / viewWidth;
    const scaleY = height / viewHeight;
    return multiply(at, [scaleX, 0, 0, scaleY, -x * scaleX, -y * scaleY]);
  }
  const fits = [width / viewWidth, height / viewHeight];
  const scale = fit === 'slice' ? Math.max(...fits) : Math.min(...fits);
  const offsetX = (width - viewWidth * scale) * alignmentShare(align, 'xMid', 'xMax');
  const offsetY = (height - viewHeight * scale) * alignmentShare(align, 'YMid', 'YMax');
  return multiply(at, [scale, 0, 0, scale, offsetX - x * scale, offsetY - y * scale]);
}

function shapeRings(node: XmlElement): Ring[] {
  switch (localName(node)) {
    case 'path':
      return pathRings(attributeOf(node, 'd') ?? '');
    case 'polygon':
    case 'polyline':
      return [pointsRing(attributeOf(node, 'points'))];
    case 'rect': {
      const width = firstNumber(node, 'width') ?? 0;
      const height = firstNumber(node, 'height') ?? 0;
      if (width <= 0 || height <= 0) return [];
      return [rectRing(firstNumber(node, 'x') ?? 0, firstNumber(node, 'y') ?? 0, width, height)];
    }
    default:
      return [];
  }
}

function shapeNames(node: XmlElement): string[] {
  const names = NAME_ATTRIBUTES.map((name) => attributeOf(node, name) ?? '');
  const title = childElements(node).find((child) => localName(child) === 'title');
  if (title) names.push(textOf(title));
  return names.map(collapse).filter(Boolean);
}

function labelOf(node: XmlElement, matrix: Matrix): ArtworkLabel | undefined {
  const text = collapse(textOf(node));
  if (!text) return undefined;
  const span = childElements(node).find((child) => localName(child) === 'tspan');
  const x = firstNumber(node, 'x') ?? (span && firstNumber(span, 'x')) ?? 0;
  const y = firstNumber(node, 'y') ?? (span && firstNumber(span, 'y')) ?? 0;
  const fontSize = fontSizeOf(node);
  const halfWidth = (text.length * fontSize * GLYPH_WIDTH) / 2;
  const alignment = inherited(node, 'text-anchor');
  const middleX = alignment === 'middle' ? x : alignment === 'end' ? x - halfWidth : x + halfWidth;
  return {
    text,
    anchor: apply(matrix, [x, y]),
    centre: apply(matrix, [middleX, y - fontSize * BASELINE_TO_MIDDLE]),
  };
}

export function readArtwork(svg: string): Artwork {
  const root = parseXml(svg);
  const artwork = findById(root, UNDERLAY_GROUP_ID);
  if (!artwork) {
    throw new UsageError(
      `The schema artwork has no #${UNDERLAY_GROUP_ID} group.`,
      'Open the schema in the editor and save it once, then retry.',
    );
  }
  const chain: XmlElement[] = [];
  for (let at = artwork.parent; at && at !== root; at = at.parent) chain.unshift(at);
  const start = chain.reduce(
    (matrix, node) => multiply(matrix, parseTransform(attributeOf(node, 'transform'))),
    IDENTITY,
  );

  const found: Artwork = { shapes: [], labels: [], shapesWithoutId: 0 };
  const visit = (node: XmlElement, outer: Matrix): void => {
    const name = localName(node);
    if (NOT_RENDERED.has(name)) return;
    let local = multiply(outer, parseTransform(attributeOf(node, 'transform')));
    if (name === 'svg') local = multiply(local, nestedSvgMatrix(node));
    if (BINDABLE_SHAPES.has(name)) {
      const id = attributeOf(node, 'id');
      const rings = shapeRings(node)
        .map((ring) => ring.map((point) => apply(local, point)))
        .filter((ring) => ring.length > 2);
      const bounds = boundsOf(rings);
      if (!id) found.shapesWithoutId += 1;
      else if (bounds) {
        found.shapes.push({
          element: id,
          rings,
          bounds,
          names: shapeNames(node),
          layer: node.parent,
        });
      }
      return;
    }
    if (name === 'text') {
      const label = labelOf(node, local);
      if (label) found.labels.push(label);
      return;
    }
    for (const child of childElements(node)) visit(child, local);
  };
  visit(artwork, start);
  return found;
}
