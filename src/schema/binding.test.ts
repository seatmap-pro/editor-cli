import { describe, expect, it } from 'vitest';
import { UsageError } from '../cli/errors.js';
import {
  backgroundFromComposite,
  bindArtwork,
  boundSections,
  outlineFromComposite,
  withViewBox,
} from './binding.js';

const GROUP_OPEN = '<g id="sm-background" transform="matrix(1.0000,0,0,1.0000,0.0000,0.0000)">';
const ARTWORK =
  '\n  <g transform="scale(2)"><rect x="0" y="0" width="50" height="25" fill="#fff"/>\n    ' +
  '<g id="sectors" stroke="#fff" pointer-events="none">' +
  '<path id="area-1" d="M0 0H10V10Z"/><path id="area-2" d="M20 0H30V10Z"/></g>\n    ' +
  '<g id="names" pointer-events="none"><text id="label-1" x="5" y="5">A</text></g></g>' +
  '<style data-sm-styles="general-bind-css">#sm-background path { opacity: 0.5; }</style>';
const COMPOSITE =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" width="100" height="50">` +
  `${GROUP_OPEN}${ARTWORK}</g><g id="sm-outlines"/>` +
  '<g id="sm-row-labels"><style>#sm-row-labels text { fill: red; }</style></g></svg>';
const VIEW_BOX = { x: -5, y: -5, width: 110, height: 60 };

describe('bindArtwork', () => {
  it('binds a shape and lifts pointer-events="none" from its ancestors only', () => {
    const result = bindArtwork(COMPOSITE, [{ element: 'area-1', section: 'guid-1' }]);

    expect(result.bound).toEqual(['area-1']);
    expect(result.svg).toContain('<path id="area-1" d="M0 0H10V10Z" data-section-id="guid-1"/>');
    expect(result.svg).toContain('<g id="sectors" stroke="#fff">');
    expect(result.svg).toContain('<g id="names" pointer-events="none">');
    expect(result.svg.replace(' data-section-id="guid-1"', '')).toBe(
      COMPOSITE.replace(' pointer-events="none"', ''),
    );
  });

  it('derives the background as the artwork group content without its placement', () => {
    const result = bindArtwork(COMPOSITE, [{ element: 'area-2', section: 'guid-2' }]);

    expect(result.backgroundSvg).toBe(
      `<svg xmlns="http://www.w3.org/2000/svg">${ARTWORK.replace(
        ' pointer-events="none"',
        '',
      ).replace(
        '<path id="area-2" d="M20 0H30V10Z"/>',
        '<path id="area-2" d="M20 0H30V10Z" data-section-id="guid-2"/>',
      )}</svg>`,
    );
  });

  it('keeps only bound shapes, their ancestors and styles in the outline layer', () => {
    const result = bindArtwork(COMPOSITE, [{ element: 'area-1', section: 'guid-1' }], VIEW_BOX);

    expect(result.outlineSvg).toBe(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 -5 110 60">${GROUP_OPEN}\n  ` +
        '<g transform="scale(2)">\n    <g id="sectors" stroke="#fff">' +
        '<path id="area-1" d="M0 0H10V10Z" data-section-id="guid-1"/></g>\n    </g>' +
        '<style data-sm-styles="general-bind-css">#sm-background path { opacity: 0.5; }</style>' +
        '</g></svg>',
    );
    expect(result.svg).toMatch(
      /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="-5 -5 110 60" /,
    );
  });

  it('keeps the root view box when none is given', () => {
    const result = bindArtwork(COMPOSITE, [{ element: 'area-1', section: 'guid-1' }]);

    expect(result.svg).toContain('viewBox="0 0 100 50"');
    expect(result.outlineSvg).toMatch(
      /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 100 50">/,
    );
  });

  it('moves a section that is already bound elsewhere', () => {
    const first = bindArtwork(COMPOSITE, [{ element: 'area-2', section: 'guid-1' }]);
    const second = bindArtwork(first.svg, [{ element: 'area-1', section: 'guid-1' }]);

    expect(second.released).toEqual(['area-2']);
    expect([...boundSections(second.svg)]).toEqual([['area-1', 'guid-1']]);
  });

  it('does not count a shape that takes another section as released', () => {
    const first = bindArtwork(COMPOSITE, [{ element: 'area-1', section: 'guid-1' }]);
    const swapped = bindArtwork(first.svg, [
      { element: 'area-2', section: 'guid-1' },
      { element: 'area-1', section: 'guid-2' },
    ]);

    expect(swapped.released).toEqual([]);
    expect(swapped.bound).toEqual(['area-2', 'area-1']);
    expect([...boundSections(swapped.svg)]).toEqual([
      ['area-1', 'guid-2'],
      ['area-2', 'guid-1'],
    ]);
  });

  it('leaves a shape that already carries the section alone', () => {
    const first = bindArtwork(COMPOSITE, [{ element: 'area-1', section: 'guid-1' }]);
    const again = bindArtwork(first.svg, [{ element: 'area-1', section: 'guid-1' }]);

    expect(again.unchanged).toEqual(['area-1']);
    expect(again.bound).toEqual([]);
    expect(again.svg).toBe(first.svg);
  });

  it('removes pointer-events from inline styles too', () => {
    const svg = COMPOSITE.replace(
      'stroke="#fff" pointer-events="none"',
      'style="stroke: #fff; pointer-events: none"',
    );
    const result = bindArtwork(svg, [{ element: 'area-1', section: 'guid-1' }]);

    expect(result.svg).toContain('<g id="sectors" style="stroke: #fff;">');
  });

  it('refuses elements that are missing, duplicated or not shapes', () => {
    const duplicated = COMPOSITE.replace('id="area-2"', 'id="area-1"');

    expect(() => bindArtwork(COMPOSITE, [{ element: 'area-9', section: 'g' }])).toThrow(
      /area-9: no such element/,
    );
    expect(() => bindArtwork(duplicated, [{ element: 'area-1', section: 'g' }])).toThrow(
      /2 elements share this id/,
    );
    expect(() => bindArtwork(COMPOSITE, [{ element: 'label-1', section: 'g' }])).toThrow(
      /<text> cannot be bound/,
    );
    expect(() => bindArtwork(COMPOSITE, [{ element: 'sectors', section: 'g' }])).toThrow(
      UsageError,
    );
  });

  it('refuses an artwork without the underlay group', () => {
    expect(() =>
      bindArtwork('<svg><path id="a"/></svg>', [{ element: 'a', section: 'g' }]),
    ).toThrow(/no #sm-background group/);
  });
});

describe('outlineFromComposite', () => {
  it('keeps auto outlines and drops their drop shadow', () => {
    const svg =
      `<svg viewBox="0 0 1 1">${GROUP_OPEN}<g><path class="x sm-outline-auto" ` +
      'filter="url(#sm-auto-outline-drop-shadow)" d="M0 0"/><path d="M1 1"/></g></g></svg>';

    expect(outlineFromComposite(svg)).toBe(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">${GROUP_OPEN}` +
        '<g><path class="x sm-outline-auto" d="M0 0"/></g></g></svg>',
    );
  });

  it('prefers a #background group when the artwork has one', () => {
    const svg =
      `<svg viewBox="0 0 1 1">${GROUP_OPEN}<g id="background">` +
      '<path id="a" data-section-id="s"/></g></g></svg>';

    expect(outlineFromComposite(svg)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">' +
        '<g id="background"><path id="a" data-section-id="s"/></g></svg>',
    );
  });
});

describe('backgroundFromComposite and withViewBox', () => {
  it('serializes a lone nested svg on its own', () => {
    const svg = `<svg>${GROUP_OPEN}<svg viewBox="0 0 5 5"><path d="M0 0"/></svg><style>x</style></g></svg>`;

    expect(backgroundFromComposite(svg)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 5 5"><path d="M0 0"/></svg>',
    );
  });

  it('carries non-structural group attributes over to the background root', () => {
    const svg = '<svg><g id="sm-background" transform="t" fill="red" width="9"><path/></g></svg>';

    expect(backgroundFromComposite(svg)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" fill="red"><path/></svg>',
    );
  });

  it('replaces the root view box', () => {
    expect(withViewBox(COMPOSITE, VIEW_BOX)).toContain('viewBox="-5 -5 110 60" width="100"');
    expect(withViewBox('<g/>', VIEW_BOX)).toBe('<g/>');
  });
});
