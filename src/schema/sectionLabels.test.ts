import { describe, expect, it } from 'vitest';
import {
  isLabelShown,
  labelChange,
  labelProblems,
  labelsPayload,
  parseSectionList,
  resolveSections,
  sectorPayload,
} from './sectionLabels.js';
import type { SeatmapDTO, SectorDTO } from '../api/types.js';

const box = (overrides: Record<string, unknown> = {}): SectorDTO =>
  ({
    ga: true,
    guid: 'box-4',
    id: 21,
    labelAnchorX: null,
    labelAnchorY: null,
    labelStyle: null,
    labelVisible: null,
    levelId: null,
    name: 'Box 4',
    outline: '',
    outlineMode: 'NONE',
    outlinePaddingBottom: null,
    outlinePaddingLeft: null,
    outlinePaddingRight: null,
    outlinePaddingTop: null,
    outlineSimplifiedMode: null,
    outlineStyle: null,
    photos: [{ url: 'https://example.com/box-4.png', thumbUrl: null, caption: 'Box 4' }],
    priceId: null,
    rlAlignMode: null,
    rlCenter: false,
    rlLeft: false,
    rlRight: false,
    rowLabelStyle: null,
    textPosition: null,
    titleFontScale: null,
    titlePosition: null,
    toRemove: false,
    transformations: [],
    x: 120.5,
    y: 8,
    zoneId: null,
    ...overrides,
  }) as unknown as SectorDTO;

const stand = box({ guid: 'stand-a', id: 22, name: 'Stand A', ga: false });

const seatmapWith = (sectors: SectorDTO[], bound = 0): SeatmapDTO => ({
  sectors,
  rows: [{ guid: 'row-1', sectorGuid: 'stand-a', name: '1', rowNumber: '1' }],
  seats: [],
  shapes: [],
  venueShape: null,
  clientViewBox: { x: 0, y: 0, width: 100, height: 50, isControlledManually: true },
  vectorBackground: {
    backgroundSvg: '<svg/>',
    viewBox: { x: 0, y: 0, width: 100, height: 50 },
    x: 0,
    y: 0,
    width: 100,
    height: 50,
    scale: 1,
    svg: `<svg><g id="sm-background">${Array.from(
      { length: bound },
      (_, index) => `<rect id="r${index}" data-section-id="s${index}"/>`,
    ).join('')}</g></svg>`,
  },
});

describe('parseSectionList', () => {
  it('reads an array of names and guids', () => {
    expect(parseSectionList('["Box 4", "stand-a"]', 'list.json')).toEqual(['Box 4', 'stand-a']);
  });

  it('refuses anything but a non-empty array of strings', () => {
    expect(() => parseSectionList('{"Box 4": true}', 'list.json')).toThrow(/JSON array/);
    expect(() => parseSectionList('[]', 'list.json')).toThrow(/JSON array/);
    expect(() => parseSectionList('["Box 4", 4]', 'list.json')).toThrow(/JSON array/);
    expect(() => parseSectionList('[', 'list.json')).toThrow(/not valid JSON/);
  });
});

describe('resolveSections', () => {
  it('finds sections by guid or by a unique name', () => {
    expect(resolveSections(['Box 4', 'stand-a'], [box(), stand]).map((s) => s.guid)).toEqual([
      'box-4',
      'stand-a',
    ]);
  });

  it('reports every name it cannot resolve', () => {
    const twin = box({ guid: 'box-4b' });
    expect(() => resolveSections(['Box 4', 'Box 9', 'stand-a', 'Stand A'], [box(), twin, stand]))
      .toThrow(`Cannot resolve 3 of 4 sections:
  2 sections are named "Box 4"; use the section guid
  the schema has no section "Box 9"
  section "Stand A" is listed twice`);
  });
});

describe('labelChange', () => {
  it('writes the style the editor writes when the label is switched off', () => {
    expect(labelChange(box(), false)).toMatchObject({
      changed: true,
      labelStyle: '{"visible":false}',
    });
  });

  it('keeps the other style keys', () => {
    const styled = box({ labelStyle: '{"color":"#ffffff","fontScale":1.5}' });
    expect(labelChange(styled, false).labelStyle).toBe(
      '{"color":"#ffffff","fontScale":1.5,"visible":false}',
    );
  });

  it('leaves a section alone when its label is already as asked', () => {
    expect(labelChange(box({ labelStyle: '{"visible":false}' }), false)).toMatchObject({
      changed: false,
      labelStyle: '{"visible":false}',
    });
    expect(labelChange(box(), true).changed).toBe(false);
    expect(labelChange(box({ labelStyle: '{"visible":false}' }), true).labelStyle).toBe(
      '{"visible":true}',
    );
  });

  it('refuses a style it cannot read', () => {
    expect(() => labelChange(box({ labelStyle: 'bold' }), false)).toThrow(/not a JSON object/);
    expect(isLabelShown(box())).toBe(true);
  });
});

describe('sectorPayload', () => {
  it('sends the fields the editor sends for a section, in its order', () => {
    expect(JSON.stringify(sectorPayload({ ...box(), labelStyle: '{"visible":false}' }))).toBe(
      JSON.stringify({
        id: 21,
        levelId: null,
        ga: true,
        name: 'Box 4',
        outline: '',
        x: 120.5,
        y: 8,
        guid: 'box-4',
        transformations: [],
        rlLeft: false,
        rlRight: false,
        rlCenter: false,
        rlAlignMode: null,
        rowLabelStyle: null,
        outlineMode: 'NONE',
        labelAnchorX: null,
        labelAnchorY: null,
        labelStyle: '{"visible":false}',
        labelVisible: null,
        outlineStyle: null,
        photos: [{ url: 'https://example.com/box-4.png', thumbUrl: null, caption: 'Box 4' }],
      }),
    );
  });

  it('keeps an SVG outline, the title settings and the outline padding', () => {
    const payload = sectorPayload(
      box({
        outline: 'M0 0H10V10Z',
        outlineMode: 'SVG',
        outlinePaddingTop: 4,
        outlinePaddingRight: 4,
        outlinePaddingBottom: 6,
        outlinePaddingLeft: 4,
        outlineSimplifiedMode: true,
        titlePosition: 'TOP',
        titleFontScale: 1.2,
      }),
    );
    expect(payload).toMatchObject({
      outline: 'M0 0H10V10Z',
      outlinePaddingBottom: 6,
      outlineSimplifiedMode: true,
      titlePosition: 'TOP',
      titleFontScale: 1.2,
    });
    expect(sectorPayload(box({ outline: 'M0 0H10Z', outlineMode: 'AUTO' })).outline).toBe('');
  });
});

describe('labelsPayload', () => {
  it('sends only the sections that change and leaves the rest of the schema alone', () => {
    const hidden = box({ guid: 'box-5', name: 'Box 5', labelStyle: '{"visible":false}' });
    const current = seatmapWith([box(), hidden, stand]);
    const payload = labelsPayload(current, [labelChange(box(), false), labelChange(hidden, false)]);
    expect(payload).toMatchObject({
      seats: [],
      rows: [],
      shapes: [],
      venueShape: null,
      guideBindingVersion: 1,
      clientViewBox: current.clientViewBox,
    });
    expect(payload.sectors.map((sector) => [sector.guid, sector.labelStyle])).toEqual([
      ['box-4', '{"visible":false}'],
    ]);
    expect(payload.vectorBackground).toBeUndefined();
  });
});

describe('labelProblems', () => {
  const before = seatmapWith([box(), stand], 2);
  const changes = [labelChange(box(), false)];
  const hiddenBox = box({ labelStyle: '{"visible":false}' });

  it('accepts a save that changed only the listed label styles', () => {
    expect(labelProblems(before, seatmapWith([hiddenBox, stand], 2), changes)).toEqual([]);
  });

  it('reports a label that did not change, other changes and lost bindings', () => {
    const moved = { ...stand, x: 999 };
    const shifted = { ...hiddenBox, y: 99 };
    expect(labelProblems(before, seatmapWith([box(), moved], 1), changes)).toEqual([
      '"Box 4": the label is still shown',
      '"Stand A" changed, though it was not listed',
      'bound artwork shapes: 2 before the save, 1 after',
    ]);
    expect(labelProblems(before, seatmapWith([shifted, stand], 2), changes)).toEqual([
      '"Box 4": more than the label style changed',
    ]);
    expect(labelProblems(before, seatmapWith([hiddenBox], 2), changes)).toEqual([
      '"Stand A" is missing after the save',
      'sectors: 2 before the save, 1 after',
    ]);
  });
});
