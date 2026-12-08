import { UsageError } from '../cli/errors.js';

export interface XmlAttribute {
  name: string;
  value: string;
}

export interface XmlElement {
  kind: 'element';
  name: string;
  attributes: XmlAttribute[];
  children: XmlNode[];
  parent: XmlElement | undefined;
}

export interface XmlRaw {
  kind: 'raw';
  text: string;
}

export type XmlNode = XmlElement | XmlRaw;

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

const MAX_CODE_POINT = 0x10ffff;

export function decodeXml(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (entity, body: string) => {
    if (!body.startsWith('#')) return ENTITIES[body] ?? entity;
    const code = body.startsWith('#x')
      ? Number.parseInt(body.slice(2), 16)
      : Number.parseInt(body.slice(1), 10);
    return code <= MAX_CODE_POINT ? String.fromCodePoint(code) : entity;
  });
}

export const escapeXml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function element(name: string, attributes: XmlAttribute[] = []): XmlElement {
  return { kind: 'element', name, attributes, children: [], parent: undefined };
}

class XmlReader {
  private index = 0;
  private root: XmlElement | undefined;
  private current: XmlElement | undefined;

  constructor(private readonly source: string) {}

  read(): XmlElement {
    while (this.index < this.source.length) {
      const open = this.source.indexOf('<', this.index);
      const textEnd = open === -1 ? this.source.length : open;
      if (textEnd > this.index) this.text(this.source.slice(this.index, textEnd));
      if (open === -1) break;
      this.index = open;
      this.markup();
    }
    if (this.current) this.fail(`<${this.current.name}> is never closed`);
    if (!this.root) this.fail('no root element');
    return this.root as XmlElement;
  }

  private fail(message: string): never {
    throw new UsageError(`The artwork SVG is not well-formed: ${message} (offset ${this.index}).`);
  }

  private text(text: string): void {
    if (this.current) this.current.children.push({ kind: 'raw', text });
    else if (text.trim()) this.fail('text outside the root element');
  }

  private raw(terminator: string): void {
    const end = this.source.indexOf(terminator, this.index);
    if (end === -1) this.fail(`missing "${terminator}"`);
    const text = this.source.slice(this.index, end + terminator.length);
    this.index = end + terminator.length;
    if (this.current) this.current.children.push({ kind: 'raw', text });
  }

  private markup(): void {
    const { source, index } = this;
    if (source.startsWith('<!--', index)) return this.raw('-->');
    if (source.startsWith('<![CDATA[', index)) return this.raw(']]>');
    if (source.startsWith('<?', index)) return this.raw('?>');
    if (source.startsWith('<!', index)) return this.declaration();
    if (source.startsWith('</', index)) return this.closeTag();
    return this.openTag();
  }

  private declaration(): void {
    let depth = 0;
    for (let at = this.index + 2; at < this.source.length; at++) {
      const char = this.source[at];
      if (char === '[') depth++;
      else if (char === ']') depth--;
      else if (char === '>' && depth <= 0) {
        this.index = at + 1;
        return;
      }
    }
    this.fail('unterminated declaration');
  }

  private closeTag(): void {
    const end = this.source.indexOf('>', this.index);
    if (end === -1) this.fail('unterminated closing tag');
    const name = this.source.slice(this.index + 2, end).trim();
    if (!this.current || this.current.name !== name) this.fail(`unexpected </${name}>`);
    this.index = end + 1;
    this.current = this.current.parent;
  }

  private name(): string {
    const match = /[^\s/>="']+/y;
    match.lastIndex = this.index;
    const found = match.exec(this.source);
    if (!found) this.fail('expected a name');
    this.index = match.lastIndex;
    return found[0];
  }

  private skipSpace(): void {
    while (/\s/.test(this.source[this.index] ?? '')) this.index++;
  }

  private attributeValue(): string {
    const quote = this.source[this.index];
    if (quote !== '"' && quote !== "'") this.fail('expected a quoted attribute value');
    const end = this.source.indexOf(quote, this.index + 1);
    if (end === -1) this.fail('unterminated attribute value');
    const value = this.source.slice(this.index + 1, end);
    this.index = end + 1;
    return quote === '"' ? value : value.replace(/"/g, '&quot;');
  }

  private openTag(): void {
    this.index++;
    const node = element(this.name());
    for (;;) {
      this.skipSpace();
      if (this.source.startsWith('/>', this.index)) {
        this.index += 2;
        this.attach(node, false);
        return;
      }
      if (this.source[this.index] === '>') {
        this.index++;
        this.attach(node, true);
        return;
      }
      if (this.index >= this.source.length) this.fail(`unterminated <${node.name}>`);
      const name = this.name();
      this.skipSpace();
      if (this.source[this.index] !== '=') this.fail(`attribute ${name} has no value`);
      this.index++;
      this.skipSpace();
      node.attributes.push({ name, value: this.attributeValue() });
    }
  }

  private attach(node: XmlElement, open: boolean): void {
    if (this.current) {
      node.parent = this.current;
      this.current.children.push(node);
    } else if (this.root) {
      this.fail('more than one root element');
    } else {
      this.root = node;
    }
    if (open) this.current = node;
  }
}

export const parseXml = (source: string): XmlElement => new XmlReader(source).read();

function write(node: XmlElement, parts: string[]): void {
  parts.push('<', node.name);
  for (const { name, value } of node.attributes) parts.push(' ', name, '="', value, '"');
  if (node.children.length === 0) {
    parts.push('/>');
    return;
  }
  parts.push('>');
  for (const child of node.children) {
    if (child.kind === 'raw') parts.push(child.text);
    else write(child, parts);
  }
  parts.push('</', node.name, '>');
}

export function serializeXml(node: XmlElement): string {
  const parts: string[] = [];
  write(node, parts);
  return parts.join('');
}

export const attributeOf = (node: XmlElement, name: string): string | undefined => {
  const raw = node.attributes.find((attribute) => attribute.name === name)?.value;
  return raw === undefined ? undefined : decodeXml(raw);
};

export const hasAttribute = (node: XmlElement, name: string): boolean =>
  node.attributes.some((attribute) => attribute.name === name);

export function setAttribute(node: XmlElement, name: string, value: string): void {
  const escaped = escapeXml(value);
  const existing = node.attributes.find((attribute) => attribute.name === name);
  if (existing) existing.value = escaped;
  else node.attributes.push({ name, value: escaped });
}

export function removeAttribute(node: XmlElement, name: string): void {
  node.attributes = node.attributes.filter((attribute) => attribute.name !== name);
}

export const childElements = (node: XmlElement): XmlElement[] =>
  node.children.filter((child): child is XmlElement => child.kind === 'element');

export function descendantsOf(node: XmlElement): XmlElement[] {
  const found: XmlElement[] = [];
  const stack = childElements(node).reverse();
  while (stack.length > 0) {
    const next = stack.pop() as XmlElement;
    found.push(next);
    stack.push(...childElements(next).reverse());
  }
  return found;
}

export const findById = (node: XmlElement, id: string): XmlElement | undefined =>
  [node, ...descendantsOf(node)].find((candidate) => attributeOf(candidate, 'id') === id);

export function contains(ancestor: XmlElement, node: XmlElement): boolean {
  for (let at: XmlElement | undefined = node; at; at = at.parent) {
    if (at === ancestor) return true;
  }
  return false;
}

export function detach(node: XmlElement): void {
  const parent = node.parent;
  if (!parent) return;
  parent.children = parent.children.filter((child) => child !== node);
  node.parent = undefined;
}

export const localName = (node: XmlElement): string => node.name.slice(node.name.indexOf(':') + 1);
