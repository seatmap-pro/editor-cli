import { describe, expect, it } from 'vitest';
import { UsageError } from '../cli/errors.js';
import {
  onClientViewBox,
  parseBindings,
  resolveBindings,
  savedProblems,
  underlayPayload,
  viewBoxOf,
} from './bind.js';
import type { SeatmapDTO, SectorDTO, VectorBackgroundDTO } from '../api/types.js';

const sector = (guid: string, name: string, ga = false): SectorDTO => ({
  guid,
  name,
  ga,
  x: 0,
  y: 0,
});

const SECTORS = [
  sector('g-1', 'North'),
  sector('g-2', 'Box 1', true),
  sector('g-3', 'Twin'),
  sector('g-4', 'Twin'),
];

const background = (svg: string, outlineSvg?: string): VectorBackgroundDTO => ({
  backgroundSvg: '<svg/>',
  svg,
  outlineSvg,
  viewBox: { x: 0, y: 0, width: 10, height: 10 },
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  scale: 1,
});

const bound = (id: string, guid: string) =>
  `<svg><g id="sm-background"><path id="${id}" data-section-id="${guid}"/></g></svg>`;

describe('parseBindings', () => {
  it('reads an object of element ids to sections', () => {
    expect(parseBindings('{"area-1": "North", "area-2": "g-2"}', 'map.json')).toEqual([
      { element: 'area-1', section: 'North' },
      { element: 'area-2', section: 'g-2' },
    ]);
  });

  it('reads a list of element and section pairs', () => {
    expect(parseBindings('[{"element": "area-1", "section": "North"}]', 'map.json')).toEqual([
      { element: 'area-1', section: 'North' },
    ]);
  });

  it('rejects files it cannot use', () => {
    expect(() => parseBindings('{', 'map.json')).toThrow(/not valid JSON/);
    expect(() => parseBindings('{}', 'map.json')).toThrow(/lists no bindings/);
    expect(() => parseBindings('[{"element": "a"}]', 'map.json')).toThrow(/entry 1/);
    expect(() => parseBindings('{"a": 5}', 'map.json')).toThrow(UsageError);
    expect(() =>
      parseBindings('[{"element": "a", "section": "x"}, {"element": "a", "section": "y"}]', 'm'),
    ).toThrow(/listed twice/);
  });
});

describe('resolveBindings', () => {
  it('resolves sections by guid or by a unique name', () => {
    expect(
      resolveBindings(
        [
          { element: 'area-1', section: 'North' },
          { element: 'area-2', section: 'g-2' },
          { element: 'area-3', section: 'g-4' },
        ],
        SECTORS,
      ),
    ).toEqual([
      { element: 'area-1', section: 'g-1', name: 'North', ga: false },
      { element: 'area-2', section: 'g-2', name: 'Box 1', ga: true },
      { element: 'area-3', section: 'g-4', name: 'Twin', ga: false },
    ]);
  });

  it('reports unknown, ambiguous and doubly used sections together', () => {
    let message = '';
    try {
      resolveBindings(
        [
          { element: 'a', section: 'South' },
          { element: 'b', section: 'Twin' },
          { element: 'c', section: 'North' },
          { element: 'd', section: 'g-1' },
        ],
        SECTORS,
      );
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('Cannot resolve 3 of 4 bindings');
    expect(message).toContain('a: the schema has no section "South"');
    expect(message).toContain('b: 2 sections are named "Twin"; use the section guid');
    expect(message).toContain('d: section "North" is also given to c');
  });
});

describe('underlayPayload', () => {
  it('changes the underlay only and keeps everything the server would otherwise reset', () => {
    const current: SeatmapDTO = {
      sectors: SECTORS,
      rows: [],
      seats: [],
      shapes: [{ type: 'label', id: 's-1', left: 0, top: 0, width: 1, height: 1 }],
      clientViewBox: { x: 1, y: 2, width: 3, height: 4, isControlledManually: true },
      venueShape: { guides: [] },
      vectorBackground: background('<svg/>'),
    };
    const next = background('<svg id="next"/>');

    expect(underlayPayload(current, next)).toEqual({
      sectors: [],
      rows: [],
      seats: [],
      shapes: current.shapes,
      clientViewBox: current.clientViewBox,
      venueShape: current.venueShape,
      guideBindingVersion: 1,
      vectorBackground: next,
    });
    expect(underlayPayload({ sectors: [], rows: [], seats: [] }, next)).toMatchObject({
      shapes: [],
      venueShape: null,
    });
  });

  it('drops the manual flag from the view box used for the artwork', () => {
    expect(viewBoxOf({ x: 1, y: 2, width: 3, height: 4, isControlledManually: true })).toEqual({
      x: 1,
      y: 2,
      width: 3,
      height: 4,
    });
    expect(viewBoxOf(undefined)).toBeUndefined();
  });
});

describe('onClientViewBox', () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g id="sm-background"/></svg>';
  const saved = background(svg, svg);
  const view = (x: number) => ({ x, y: 0, width: 10, height: 10, isControlledManually: false });

  it('leaves a backup alone while the view box is the one it was taken with', () => {
    expect(onClientViewBox(saved, view(0), view(0))).toBe(saved);
    expect(onClientViewBox(saved, view(0), undefined)).toBe(saved);
  });

  it('moves the artwork and the outline layer to the current view box', () => {
    const moved = onClientViewBox(saved, view(0), view(-5));

    expect(moved.svg).toBe(svg.replace('viewBox="0 0 10 10"', 'viewBox="-5 0 10 10"'));
    expect(moved.outlineSvg).toBe(moved.svg);
    expect(moved.backgroundSvg).toBe(saved.backgroundSvg);
  });
});

describe('savedProblems', () => {
  const binding = { element: 'area-1', section: 'g-1', name: 'North', ga: false };
  const before: SeatmapDTO = { sectors: SECTORS, rows: [], seats: [] };

  it('accepts a schema that reads back bound in the artwork and the outline', () => {
    const saved = {
      ...before,
      vectorBackground: background(bound('area-1', 'g-1'), bound('area-1', 'g-1')),
    };
    expect(savedProblems(before, saved, [binding])).toEqual([]);
  });

  it('reports a missing binding, a missing outline and changed counts', () => {
    expect(
      savedProblems(before, { ...before, vectorBackground: background('<svg/>') }, [binding]),
    ).toEqual(['area-1 is not bound to "North" in the saved artwork']);
    expect(
      savedProblems(before, { ...before, vectorBackground: background(bound('area-1', 'g-1')) }, [
        binding,
      ]),
    ).toEqual(['area-1 is missing from the saved outline layer']);
    expect(savedProblems(before, { ...before, sectors: SECTORS.slice(1) }, [])).toEqual([
      'sectors: 4 before the save, 3 after',
    ]);
  });
});
