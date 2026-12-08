import { describe, expect, it } from 'vitest';
import { foldName, mapArtwork } from './mapping.js';
import type { MappedShape } from './mapping.js';
import type { RowDTO, SeatDTO, SeatmapDTO, SectorDTO } from '../api/types.js';

interface SectionSpec {
  name: string;
  ga?: boolean;
  seats: [number, number][];
}

function seatmapOf(svg: string, specs: readonly SectionSpec[]): SeatmapDTO {
  const sectors: SectorDTO[] = [];
  const rows: RowDTO[] = [];
  const seats: SeatDTO[] = [];
  specs.forEach((spec, index) => {
    const guid = `section-${index}`;
    sectors.push({ guid, name: spec.name, ga: spec.ga ?? false, x: 0, y: 0 });
    rows.push({ guid: `row-${index}`, sectorGuid: guid, name: '1', rowNumber: '1' });
    spec.seats.forEach(([ax, ay], seat) => {
      seats.push({
        guid: `seat-${index}-${seat}`,
        rowGuid: `row-${index}`,
        name: String(seat + 1),
        x: 0,
        y: 0,
        ax,
        ay,
      });
    });
  });
  const area = { x: 0, y: 0, width: 400, height: 200 };
  return {
    sectors,
    rows,
    seats,
    vectorBackground: { backgroundSvg: svg, viewBox: area, ...area, scale: 1, svg },
  };
}

const wrap = (inner: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><g id="sm-background" transform="matrix(2,0,0,2,0,0)">${inner}</g></svg>`;

const ARTWORK = wrap(`
  <g id="art"><rect id="frame" x="0" y="0" width="200" height="100"/><rect id="copy-a1" x="10" y="0" width="50" height="50"/></g>
  <g id="sections" transform="translate(10 0)">
    <path id="shape-a1" d="M0 0H50V50H0Z"/>
    <rect id="shape-b1" x="60" y="0" width="50" height="50"/>
    <polygon id="shape-box" points="120,0 170,0 170,50 120,50"/>
    <rect id="shape-walk" x="0" y="60" width="50" height="30"/>
  </g>
  <g id="names" font-size="10" transform="translate(10 0)">
    <text x="25" y="25" text-anchor="middle">Sector A1</text>
    <text x="85" y="25" text-anchor="middle">Sector B<tspan>1</tspan></text>
    <text x="5" y="80">Promenade</text>
  </g>`);

const SECTIONS: SectionSpec[] = [
  {
    name: 'Sector A1',
    seats: [
      [40, 40],
      [100, 60],
    ],
  },
  {
    name: 'Sector В1',
    seats: [
      [160, 50],
      [200, 50],
    ],
  },
  { name: 'Box', ga: true, seats: [[300, 50]] },
  { name: 'Sector C1', seats: [[390, 190]] },
];

const byElement = (rows: readonly MappedShape[], element: string): MappedShape => {
  const row = rows.find((candidate) => candidate.element === element);
  if (!row) throw new Error(`no row for ${element}`);
  return row;
};

describe('foldName', () => {
  it('folds Cyrillic look-alikes, case and spacing', () => {
    expect(foldName('Сектор  С110')).toBe(foldName('Cektop C110'));
    expect(foldName(' Ложа 1 ')).toBe(foldName('ЛОЖА1'));
    expect(foldName('Sector В1')).toBe(foldName('sector b1'));
  });

  it('keeps names apart that differ in more than look', () => {
    expect(foldName('Ложа 1')).not.toBe(foldName('Ложа 2'));
    expect(foldName('Сектор Д1')).not.toBe(foldName('Сектор A1'));
  });
});

describe('mapArtwork', () => {
  const mapping = mapArtwork(seatmapOf(ARTWORK, SECTIONS));

  it('binds a shape whose label and seats agree', () => {
    expect(byElement(mapping.rows, 'shape-a1')).toMatchObject({
      section: { guid: 'section-0', name: 'Sector A1', ga: false },
      match: 'exact',
      seatsInside: 2,
      sectionSeats: 2,
      otherSeats: 0,
      status: 'ok',
    });
  });

  it('accepts a label that differs only in look-alike letters and says so', () => {
    expect(byElement(mapping.rows, 'shape-b1')).toMatchObject({
      section: { guid: 'section-1' },
      label: 'Sector B1',
      match: 'look-alike',
      status: 'ok',
      note: 'names differ in case, spacing or look-alike letters',
    });
  });

  it('marks a shape that only the seats identify', () => {
    expect(byElement(mapping.rows, 'shape-box')).toMatchObject({
      section: { guid: 'section-2', ga: true },
      match: 'seats',
      status: 'seats-only',
    });
  });

  it('keeps the copy in the layer with more matches and drops the other', () => {
    expect(byElement(mapping.rows, 'copy-a1')).toMatchObject({
      status: 'none',
      note: 'same section as shape-a1, which is kept',
    });
  });

  it('does not bind containers or shapes without a section', () => {
    expect(byElement(mapping.rows, 'frame')).toMatchObject({
      section: undefined,
      status: 'none',
      note: 'holds seats of 4 sections',
    });
    expect(byElement(mapping.rows, 'shape-walk')).toMatchObject({
      label: 'Promenade',
      section: undefined,
      status: 'none',
    });
  });

  it('does not name a container after the one label it holds', () => {
    const ring = mapArtwork(
      seatmapOf(
        wrap('<rect id="ring" x="0" y="0" width="100" height="50"/><text x="10" y="20">A1</text>'),
        [
          { name: 'A1', seats: [[40, 40]] },
          {
            name: 'B1',
            seats: [
              [100, 40],
              [120, 40],
              [140, 40],
            ],
          },
        ],
      ),
    );
    expect(byElement(ring.rows, 'ring')).toMatchObject({
      label: 'A1',
      section: undefined,
      status: 'none',
      note: 'holds seats of 2 sections',
    });
  });

  it('reads a label split over lines as one name', () => {
    const lines = mapArtwork(
      seatmapOf(
        wrap(
          '<rect id="stand" x="0" y="0" width="100" height="50"/><text x="10" y="20"><tspan x="10" y="20">Sector</tspan><tspan x="10" y="36">A1</tspan></text>',
        ),
        [{ name: 'Sector A1', seats: [[40, 40]] }],
      ),
    );
    expect(byElement(lines.rows, 'stand')).toMatchObject({
      label: 'Sector A1',
      match: 'exact',
      status: 'ok',
    });
  });

  it('reads labels written as CDATA or sized against their parent', () => {
    const labels = mapArtwork(
      seatmapOf(
        wrap(
          '<rect id="stand-a" x="0" y="0" width="100" height="50"/>' +
            '<rect id="stand-b" x="100" y="0" width="100" height="50"/>' +
            '<g font-size="10"><text x="-20" y="30" font-size="5em">A1</text></g>' +
            '<text x="150" y="25" text-anchor="middle"><![CDATA[B1]]></text>',
        ),
        [
          { name: 'A1', seats: [[100, 50]] },
          { name: 'B1', seats: [[300, 50]] },
        ],
      ),
    );
    expect(byElement(labels.rows, 'stand-a')).toMatchObject({ label: 'A1', status: 'ok' });
    expect(byElement(labels.rows, 'stand-b')).toMatchObject({ label: 'B1', status: 'ok' });
  });

  it('places nested svg content by its view box and aspect ratio', () => {
    const nested = mapArtwork(
      seatmapOf(
        wrap(
          '<svg width="100" height="50" viewBox="0 0 50 50"><rect id="centred" x="0" y="0" width="50" height="50"/></svg>' +
            '<svg y="60" viewBox="10 10 20 20"><rect id="shifted" x="10" y="10" width="20" height="20"/></svg>',
        ),
        [
          { name: 'A1', seats: [[100, 50]] },
          { name: 'B1', seats: [[30, 50]] },
          { name: 'C1', seats: [[10, 130]] },
        ],
      ),
    );
    expect(byElement(nested.rows, 'centred')).toMatchObject({
      section: { name: 'A1' },
      otherSeats: 0,
      status: 'seats-only',
    });
    expect(byElement(nested.rows, 'shifted')).toMatchObject({
      section: { name: 'C1' },
      status: 'seats-only',
    });
  });

  it('lists the sections that no shape claims', () => {
    expect(mapping.sectionsWithoutShape).toEqual([{ guid: 'section-3', name: 'Sector C1' }]);
    expect(mapping.shapesWithoutId).toBe(0);
  });

  it('flags a label whose seats lie partly outside the shape', () => {
    const partial = mapArtwork(
      seatmapOf(
        wrap('<rect id="half" x="0" y="0" width="50" height="50"/><text x="10" y="20">A1</text>'),
        [
          {
            name: 'A1',
            seats: [
              [50, 50],
              [150, 50],
            ],
          },
        ],
      ),
    );
    expect(byElement(partial.rows, 'half')).toMatchObject({
      status: 'check',
      note: '1 of 2 seats inside',
    });
  });

  it('asks for a review when two shapes of one layer claim a section', () => {
    const twins = mapArtwork(
      seatmapOf(
        wrap(
          '<g><rect id="one" x="0" y="0" width="50" height="50"/><rect id="two" x="0" y="0" width="50" height="50"/></g><text x="10" y="20">A1</text>',
        ),
        [{ name: 'A1', seats: [[50, 50]] }],
      ),
    );
    expect(twins.rows.map((row) => [row.element, row.status, row.note])).toEqual([
      ['one', 'check', 'also matched by two'],
      ['two', 'check', 'also matched by one'],
    ]);
    expect(twins.sectionsWithoutShape).toEqual([{ guid: 'section-0', name: 'A1' }]);
  });

  it('counts shapes that have no id', () => {
    const anonymous = mapArtwork(seatmapOf(wrap('<rect x="0" y="0" width="5" height="5"/>'), []));
    expect(anonymous.rows).toEqual([]);
    expect(anonymous.shapesWithoutId).toBe(1);
  });

  it('refuses a schema without artwork', () => {
    expect(() => mapArtwork({ sectors: [], rows: [], seats: [] })).toThrow(/no underlay artwork/);
  });
});
