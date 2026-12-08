import { describe, expect, it } from 'vitest';
import { UsageError } from '../cli/errors.js';
import {
  attributeOf,
  decodeXml,
  descendantsOf,
  findById,
  parseXml,
  serializeXml,
  setAttribute,
} from './xml.js';

const CANONICAL =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g id="a" fill="#fff">\n  ' +
  '<path id="p" d="M0 0H5"/><text x="1">A &amp; B</text></g><g id="empty"/></svg>';

describe('parseXml and serializeXml', () => {
  it('round-trips serializer output byte for byte', () => {
    expect(serializeXml(parseXml(CANONICAL))).toBe(CANONICAL);
  });

  it('keeps comments, CDATA and processing instructions inside the root', () => {
    const svg = '<svg><!-- note --><style><![CDATA[a > b {}]]></style><?pi data?></svg>';
    expect(serializeXml(parseXml(svg))).toBe(svg);
  });

  it('drops the prolog and doctype the way an element serializer does', () => {
    const svg = '<?xml version="1.0"?>\n<!DOCTYPE svg [<!ENTITY x "y">]>\n<svg><g/></svg>\n';
    expect(serializeXml(parseXml(svg))).toBe('<svg><g/></svg>');
  });

  it('writes empty elements self-closed and requotes single-quoted values', () => {
    expect(serializeXml(parseXml(`<svg><g title='say "hi"'></g></svg>`))).toBe(
      '<svg><g title="say &quot;hi&quot;"/></svg>',
    );
  });

  it('reads attribute values that contain markup characters', () => {
    const root = parseXml('<svg><g data-x="a>b" id="g"/></svg>');
    expect(attributeOf(findById(root, 'g')!, 'data-x')).toBe('a>b');
  });

  it('rejects documents that are not well-formed', () => {
    expect(() => parseXml('<svg><g></svg>')).toThrow(UsageError);
    expect(() => parseXml('<svg><g>')).toThrow(UsageError);
    expect(() => parseXml('<svg/><svg/>')).toThrow(UsageError);
    expect(() => parseXml('plain text')).toThrow(UsageError);
    expect(() => parseXml('<svg a=1/>')).toThrow(UsageError);
  });
});

describe('attribute helpers', () => {
  it('decodes named and numeric entities', () => {
    expect(decodeXml('&lt;a&gt; &amp; &quot;b&quot; &#65;&#x42; &unknown;')).toBe(
      '<a> & "b" AB &unknown;',
    );
  });

  it('leaves character references beyond Unicode as written', () => {
    expect(decodeXml('&#x110000;&#1114112;&#x10FFFF;')).toBe('&#x110000;&#1114112;\u{10FFFF}');
  });

  it('escapes new values and replaces existing ones in place', () => {
    const root = parseXml('<svg id="r" class="x"/>');
    setAttribute(root, 'id', 'a&b');
    setAttribute(root, 'data-new', '"q"');
    expect(serializeXml(root)).toBe('<svg id="a&amp;b" class="x" data-new="&quot;q&quot;"/>');
  });

  it('lists descendants in document order', () => {
    const ids = descendantsOf(parseXml(CANONICAL)).map(
      (node) => attributeOf(node, 'id') ?? node.name,
    );
    expect(ids).toEqual(['a', 'p', 'text', 'empty']);
  });
});
