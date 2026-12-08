import { UsageError } from '../cli/errors.js';
import type { ViewBox } from '../api/types.js';
import {
  ROW_LABELS_GROUP_ID,
  SVG_NS,
  UNDERLAY_GROUP_ID,
  isStructuralAttribute,
} from './underlay.js';
import {
  attributeOf,
  childElements,
  contains,
  descendantsOf,
  detach,
  element,
  findById,
  hasAttribute,
  localName,
  parseXml,
  removeAttribute,
  serializeXml,
  setAttribute,
} from './xml.js';
import type { XmlElement } from './xml.js';

export const BOUND_SECTION_ATTRIBUTE = 'data-section-id';

const BINDABLE_SHAPES = new Set(['rect', 'polyline', 'path', 'polygon']);
const POINTER_EVENTS = 'pointer-events';
const AUTO_OUTLINE_CLASS = 'sm-outline-auto';
const AUTO_OUTLINE_SHADOW_FILTER = 'url(#sm-auto-outline-drop-shadow)';

export interface SectionBinding {
  element: string;
  section: string;
}

export interface BoundArtwork {
  svg: string;
  backgroundSvg: string | undefined;
  outlineSvg: string | undefined;
  bound: string[];
  unchanged: string[];
  released: string[];
}

const isOff = (value: string | undefined): boolean => value?.trim().toLowerCase() === 'none';

const viewBoxValue = (viewBox: ViewBox): string =>
  `${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}`;

function artworkOf(root: XmlElement): XmlElement {
  if (localName(root) !== 'svg') {
    throw new UsageError('The schema artwork is not an SVG document.');
  }
  const artwork = findById(root, UNDERLAY_GROUP_ID);
  if (!artwork) {
    throw new UsageError(
      `The schema artwork has no #${UNDERLAY_GROUP_ID} group.`,
      'Open the schema in the editor and save it once, then retry.',
    );
  }
  return artwork;
}

export function boundSections(svg: string): Map<string, string> {
  const root = parseXml(svg);
  const artwork = findById(root, UNDERLAY_GROUP_ID) ?? root;
  const bound = new Map<string, string>();
  for (const node of descendantsOf(artwork)) {
    const section = attributeOf(node, BOUND_SECTION_ATTRIBUTE);
    const id = attributeOf(node, 'id');
    if (section && id) bound.set(id, section);
  }
  return bound;
}

function withoutPointerEventsStyle(style: string): string | undefined {
  const declarations = style
    .split(';')
    .map((declaration) => declaration.trim())
    .filter(Boolean);
  const kept = declarations.filter((declaration) => {
    const [property, ...value] = declaration.split(':');
    return property?.trim().toLowerCase() !== POINTER_EVENTS || !isOff(value.join(':'));
  });
  if (kept.length === declarations.length) return style;
  return kept.length === 0 ? undefined : kept.map((declaration) => `${declaration};`).join(' ');
}

function restorePointerEvents(node: XmlElement): void {
  if (isOff(attributeOf(node, POINTER_EVENTS))) removeAttribute(node, POINTER_EVENTS);
  const style = attributeOf(node, 'style');
  if (style === undefined || !style.toLowerCase().includes(POINTER_EVENTS)) return;
  const next = withoutPointerEventsStyle(style);
  if (next === style) return;
  if (next === undefined || !next.trim()) removeAttribute(node, 'style');
  else setAttribute(node, 'style', next);
}

function restorePointerEventsFor(artwork: XmlElement, bound: XmlElement): void {
  if (!contains(artwork, bound)) return;
  descendantsOf(bound).forEach(restorePointerEvents);
  for (let at: XmlElement | undefined = bound; at; at = at.parent) {
    restorePointerEvents(at);
    if (at === artwork) break;
  }
}

function indexIds(artwork: XmlElement): Map<string, XmlElement[]> {
  const index = new Map<string, XmlElement[]>();
  for (const node of [artwork, ...descendantsOf(artwork)]) {
    const id = attributeOf(node, 'id');
    if (id === undefined) continue;
    index.set(id, [...(index.get(id) ?? []), node]);
  }
  return index;
}

function targetsOf(artwork: XmlElement, bindings: readonly SectionBinding[]): XmlElement[] {
  const index = indexIds(artwork);
  const problems: string[] = [];
  const targets = bindings.map(({ element: id }) => {
    const matches = index.get(id) ?? [];
    const [first] = matches;
    if (!first) problems.push(`${id}: no such element in the artwork`);
    else if (matches.length > 1) problems.push(`${id}: ${matches.length} elements share this id`);
    else if (!BINDABLE_SHAPES.has(localName(first).toLowerCase())) {
      problems.push(
        `${id}: <${first.name}> cannot be bound; use a path, rect, polygon or polyline`,
      );
    }
    return first;
  });
  if (problems.length > 0) {
    throw new UsageError(
      `Cannot bind ${problems.length} of ${bindings.length} artwork elements:\n  ${problems.join('\n  ')}`,
    );
  }
  return targets as XmlElement[];
}

function nestedSvgOf(group: XmlElement): XmlElement | undefined {
  const children = childElements(group).filter((child) => child.name.toLowerCase() !== 'style');
  const [only] = children;
  if (children.length !== 1 || !only) return undefined;
  const tag = only.name.toLowerCase();
  if (tag === 'svg') return only;
  if (tag === 'foreignobject') {
    return descendantsOf(only).find((node) => node.name.toLowerCase() === 'svg');
  }
  return undefined;
}

export function backgroundFromComposite(svg: string): string | undefined {
  const group = findById(parseXml(svg), UNDERLAY_GROUP_ID);
  if (!group) return undefined;
  removeAttribute(group, 'transform');
  const nested = nestedSvgOf(group);
  if (nested) {
    const standalone = element(nested.name, [...nested.attributes]);
    if (!hasAttribute(nested, 'xmlns'))
      standalone.attributes.unshift({ name: 'xmlns', value: SVG_NS });
    standalone.children = nested.children;
    return serializeXml(standalone);
  }
  const wrapper = element('svg', [
    { name: 'xmlns', value: SVG_NS },
    ...group.attributes.filter(({ name }) => name !== 'id' && !isStructuralAttribute(name)),
  ]);
  wrapper.children = group.children;
  return serializeXml(wrapper);
}

const hasClass = (node: XmlElement, name: string): boolean =>
  (attributeOf(node, 'class') ?? '').split(/\s+/).includes(name);

interface OutlineMarks {
  bound: boolean;
  auto: boolean;
  rowLabels: boolean;
}

function markDescendants(root: XmlElement): Map<XmlElement, OutlineMarks> {
  const marks = new Map<XmlElement, OutlineMarks>();
  const visit = (node: XmlElement): OutlineMarks => {
    const own: OutlineMarks = { bound: false, auto: false, rowLabels: false };
    for (const child of childElements(node)) {
      const below = visit(child);
      own.bound ||= below.bound || hasAttribute(child, BOUND_SECTION_ATTRIBUTE);
      own.auto ||= below.auto || hasClass(child, AUTO_OUTLINE_CLASS);
      own.rowLabels ||= below.rowLabels || attributeOf(child, 'id') === ROW_LABELS_GROUP_ID;
    }
    marks.set(node, own);
    return own;
  };
  visit(root);
  return marks;
}

function keepsForOutline(
  node: XmlElement,
  marks: OutlineMarks | undefined,
  rowLabels: XmlElement | undefined,
): boolean {
  if (node.name === 'style') return true;
  if (marks?.bound) return true;
  if (attributeOf(node, BOUND_SECTION_ATTRIBUTE)) return true;
  if (marks?.auto) return true;
  if (hasClass(node, AUTO_OUTLINE_CLASS)) {
    if (attributeOf(node, 'filter') === AUTO_OUTLINE_SHADOW_FILTER) removeAttribute(node, 'filter');
    return true;
  }
  if (attributeOf(node, 'id') === ROW_LABELS_GROUP_ID) return true;
  if (marks?.rowLabels) return true;
  return rowLabels !== undefined && contains(rowLabels, node);
}

export function outlineFromComposite(svg: string, viewBox?: ViewBox): string | undefined {
  const root = parseXml(svg);
  const nodes = [root, ...descendantsOf(root)];
  const marks = markDescendants(root);
  const rowLabels = nodes.find((node) => attributeOf(node, 'id') === ROW_LABELS_GROUP_ID);
  let rootRemoved = false;
  for (const node of nodes) {
    if (keepsForOutline(node, marks.get(node), rowLabels)) continue;
    if (node === root) rootRemoved = true;
    detach(node);
  }
  if (rootRemoved) return undefined;
  const background = findById(root, 'background') ?? findById(root, UNDERLAY_GROUP_ID);
  if (!background) return undefined;
  const value = viewBox ? viewBoxValue(viewBox) : attributeOf(root, 'viewBox');
  const wrapper = element('svg', [{ name: 'xmlns', value: SVG_NS }]);
  if (value !== undefined) setAttribute(wrapper, 'viewBox', value);
  wrapper.children = [background];
  return serializeXml(wrapper);
}

export function withViewBox(svg: string, viewBox: ViewBox): string {
  const root = parseXml(svg);
  if (root.name !== 'svg') return svg;
  setAttribute(root, 'viewBox', viewBoxValue(viewBox));
  return serializeXml(root);
}

export function bindArtwork(
  svg: string,
  bindings: readonly SectionBinding[],
  viewBox?: ViewBox,
): BoundArtwork {
  const root = parseXml(svg);
  const artwork = artworkOf(root);
  const targets = targetsOf(artwork, bindings);
  const result: Pick<BoundArtwork, 'bound' | 'unchanged' | 'released'> = {
    bound: [],
    unchanged: [],
    released: [],
  };

  bindings.forEach(({ element: id, section }, index) => {
    const target = targets[index] as XmlElement;
    if (attributeOf(target, BOUND_SECTION_ATTRIBUTE) === section) {
      result.unchanged.push(id);
      return;
    }
    for (const other of descendantsOf(artwork)) {
      if (other === target || attributeOf(other, BOUND_SECTION_ATTRIBUTE) !== section) continue;
      removeAttribute(other, BOUND_SECTION_ATTRIBUTE);
      if (!targets.includes(other))
        result.released.push(attributeOf(other, 'id') ?? `<${other.name}>`);
    }
    setAttribute(target, BOUND_SECTION_ATTRIBUTE, section);
    restorePointerEventsFor(artwork, target);
    result.bound.push(id);
  });

  const composite = serializeXml(root);
  return {
    svg: viewBox ? withViewBox(composite, viewBox) : composite,
    backgroundSvg: backgroundFromComposite(composite),
    outlineSvg: outlineFromComposite(composite, viewBox),
    ...result,
  };
}
