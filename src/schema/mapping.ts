import { UsageError } from '../cli/errors.js';
import type { SeatmapDTO, SectorDTO } from '../api/types.js';
import { collapse, readArtwork } from './artworkShapes.js';
import type { ArtworkShape } from './artworkShapes.js';
import { inBounds, insideRings } from './svgGeometry.js';
import type { Point } from './svgGeometry.js';
import type { XmlElement } from './xml.js';

const LOOK_ALIKES: Record<string, string> = {
  А: 'A',
  В: 'B',
  Е: 'E',
  І: 'I',
  Ј: 'J',
  К: 'K',
  М: 'M',
  Н: 'H',
  О: 'O',
  Р: 'P',
  С: 'C',
  Ѕ: 'S',
  Т: 'T',
  У: 'Y',
  Х: 'X',
};

export type MatchKind = 'exact' | 'look-alike' | 'seats' | 'none';
export type MappingStatus = 'ok' | 'name-only' | 'seats-only' | 'check' | 'none';

export interface MappedShape {
  element: string;
  label: string;
  section: { guid: string; name: string; ga: boolean } | undefined;
  match: MatchKind;
  seatsInside: number;
  sectionSeats: number;
  otherSeats: number;
  sectionsInside: number;
  status: MappingStatus;
  note: string | undefined;
}

export interface ArtworkMapping {
  rows: MappedShape[];
  sectionsWithoutShape: { guid: string; name: string }[];
  shapesWithoutId: number;
}

interface NameMatch {
  sector: SectorDTO;
  kind: 'exact' | 'look-alike';
  label: string;
}

interface SectionSeats {
  sector: SectorDTO;
  points: Point[];
}

interface Judged {
  row: MappedShape;
  shape: ArtworkShape;
}

const ACCEPTED: ReadonlySet<MappingStatus> = new Set(['ok', 'name-only', 'seats-only']);
const RANK: Record<MappingStatus, number> = {
  ok: 0,
  'name-only': 1,
  'seats-only': 1,
  check: 2,
  none: 3,
};

export const foldName = (name: string): string =>
  [...name.normalize('NFC').toUpperCase()]
    .map((character) => LOOK_ALIKES[character] ?? character)
    .join('')
    .replace(/\s+/g, '')
    .toLowerCase();

const contains = (shape: ArtworkShape, point: Point): boolean =>
  inBounds(shape.bounds, point) && insideRings(shape.rings, point);

function seatsBySection(seatmap: SeatmapDTO): Map<string, SectionSeats> {
  const sections = new Map<string, SectionSeats>(
    seatmap.sectors.map((sector) => [sector.guid, { sector, points: [] }]),
  );
  const rowSection = new Map(seatmap.rows.map((row) => [row.guid, row.sectorGuid]));
  for (const seat of seatmap.seats) {
    const section = sections.get(rowSection.get(seat.rowGuid) ?? '');
    if (section && Number.isFinite(seat.ax) && Number.isFinite(seat.ay)) {
      section.points.push([seat.ax, seat.ay]);
    }
  }
  return sections;
}

function namedSections(
  texts: readonly string[],
  sectors: readonly SectorDTO[],
): Map<string, NameMatch> {
  const found = new Map<string, NameMatch>();
  for (const label of texts) {
    for (const kind of ['exact', 'look-alike'] as const) {
      const key = kind === 'exact' ? collapse : foldName;
      const matches = sectors.filter((sector) => key(sector.name) === key(label));
      if (matches.length === 0) continue;
      for (const sector of matches) {
        if (!found.has(sector.guid)) found.set(sector.guid, { sector, kind, label });
      }
      break;
    }
  }
  return found;
}

function countSeats(shape: ArtworkShape, sections: Map<string, SectionSeats>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [guid, { points }] of sections) {
    const inside = points.filter((point) => contains(shape, point)).length;
    if (inside > 0) counts.set(guid, inside);
  }
  return counts;
}

function judgeShape(
  shape: ArtworkShape,
  texts: readonly string[],
  seatmap: SeatmapDTO,
  sections: Map<string, SectionSeats>,
): MappedShape {
  const named = namedSections(texts, seatmap.sectors);
  const counts = countSeats(shape, sections);
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const [top] = [...counts].sort((a, b) => b[1] - a[1]);
  const topCount = top?.[1] ?? 0;
  const most = top ? sections.get(top[0]) : undefined;
  const bySeats =
    most && topCount === most.points.length && topCount === total ? most.sector : undefined;
  const onlyName = named.size === 1 ? [...named.values()][0] : undefined;
  const holdsMostSeats = (match: NameMatch): boolean =>
    (counts.get(match.sector.guid) ?? 0) * 2 >= total;
  const name = bySeats
    ? named.get(bySeats.guid)
    : onlyName && holdsMostSeats(onlyName)
      ? onlyName
      : undefined;
  const sector = bySeats ?? name?.sector;
  const seatsInside = sector ? (counts.get(sector.guid) ?? 0) : 0;
  const sectionSeats = sector ? (sections.get(sector.guid)?.points.length ?? 0) : 0;
  const row: MappedShape = {
    element: shape.element,
    label: name?.label ?? texts[0] ?? '',
    section: sector && { guid: sector.guid, name: sector.name, ga: sector.ga },
    match: name?.kind ?? (sector ? 'seats' : 'none'),
    seatsInside,
    sectionSeats,
    otherSeats: total - seatsInside,
    sectionsInside: counts.size,
    status: 'none',
    note: undefined,
  };
  const verdict = (status: MappingStatus, note?: string): MappedShape => ({ ...row, status, note });

  if (bySeats && name) {
    return verdict(
      'ok',
      name.kind === 'look-alike'
        ? 'names differ in case, spacing or look-alike letters'
        : undefined,
    );
  }
  if (bySeats && named.size > 0) {
    const labels = [...named.values()].map((match) => match.sector.name).join(', ');
    return verdict('check', `seats of ${bySeats.name}, labelled ${labels}`);
  }
  if (bySeats) return verdict('seats-only', 'no label matches; seats agree');
  if (name && sectionSeats === 0) return verdict('name-only', 'the section has no seats');
  if (name && seatsInside < sectionSeats) {
    return verdict('check', `${seatsInside} of ${sectionSeats} seats inside`);
  }
  if (name) return verdict('check', `${row.otherSeats} seats of other sections inside`);
  if (counts.size === 1 && most) {
    return verdict(
      'check',
      `holds ${topCount} of ${most.points.length} seats of ${most.sector.name}`,
    );
  }
  if (counts.size > 1) return verdict('none', `holds seats of ${counts.size} sections`);
  if (named.size > 1) return verdict('none', `holds labels of ${named.size} sections`);
  return verdict('none');
}

function settleDuplicates(judged: readonly Judged[]): void {
  const layerScore = new Map<XmlElement | undefined, number>();
  for (const { row, shape } of judged) {
    if (ACCEPTED.has(row.status))
      layerScore.set(shape.layer, (layerScore.get(shape.layer) ?? 0) + 1);
  }
  const claims = new Map<string, Judged[]>();
  for (const entry of judged) {
    const guid = entry.row.section?.guid;
    if (guid && ACCEPTED.has(entry.row.status))
      claims.set(guid, [...(claims.get(guid) ?? []), entry]);
  }
  const score = ({ row, shape }: Judged): number[] => [
    RANK[row.status],
    -(layerScore.get(shape.layer) ?? 0),
  ];
  for (const claimed of claims.values()) {
    if (claimed.length < 2) continue;
    claimed.sort((a, b) => {
      const left = score(a);
      const right = score(b);
      const at = left.findIndex((value, index) => value !== right[index]);
      return at === -1 ? 0 : left[at]! - right[at]!;
    });
    const [winner, runnerUp] = claimed as [Judged, Judged];
    const layerOf = (entry: Judged): number => layerScore.get(entry.shape.layer) ?? 0;
    const clear =
      RANK[winner.row.status] < RANK[runnerUp.row.status] || layerOf(winner) > layerOf(runnerUp);
    for (const entry of claimed) {
      const others = claimed.filter((other) => other !== entry).map((other) => other.row.element);
      if (!clear) {
        entry.row.status = 'check';
        entry.row.note = `also matched by ${others.join(', ')}`;
      } else if (entry !== winner) {
        entry.row.status = 'none';
        entry.row.note = `same section as ${winner.row.element}, which is kept`;
      }
    }
  }
}

export function mapArtwork(seatmap: SeatmapDTO): ArtworkMapping {
  const svg = seatmap.vectorBackground?.svg;
  if (!svg) throw new UsageError('The schema has no underlay artwork to map.');
  const { shapes, labels, shapesWithoutId } = readArtwork(svg);
  const sections = seatsBySection(seatmap);

  const judged: Judged[] = shapes.map((shape) => {
    const inside = labels
      .filter((label) => contains(shape, label.centre) || contains(shape, label.anchor))
      .map((label) => label.text);
    const texts = [...shape.names, ...inside];
    const candidates = texts.length > 1 ? [...texts, texts.join(' ')] : texts;
    return { shape, row: judgeShape(shape, candidates, seatmap, sections) };
  });
  settleDuplicates(judged);

  const rows = judged.map(({ row }) => row);
  const mapped = new Set(
    rows.filter((row) => ACCEPTED.has(row.status)).map((row) => row.section?.guid),
  );
  return {
    rows,
    sectionsWithoutShape: seatmap.sectors
      .filter((sector) => !mapped.has(sector.guid))
      .map((sector) => ({ guid: sector.guid, name: sector.name })),
    shapesWithoutId,
  };
}
