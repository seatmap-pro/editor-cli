import { UsageError } from '../cli/errors.js';
import { boundSections } from './binding.js';
import type { SeatmapDTO, SectorDTO } from '../api/types.js';

export interface LabelChange {
  sector: SectorDTO;
  visible: boolean;
  changed: boolean;
  labelStyle: string | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseSectionList(text: string, source: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`${source} is not valid JSON: ${(error as Error).message}`);
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    !parsed.every((entry): entry is string => typeof entry === 'string' && entry.length > 0)
  ) {
    throw new UsageError(
      `${source} must be a non-empty JSON array of section names or guids`,
      'Example: ["Box 1", "Box 2", "11111111-1111-4111-8111-111111111111"]',
    );
  }
  return parsed;
}

export function resolveSections(
  requested: readonly string[],
  sectors: readonly SectorDTO[],
): SectorDTO[] {
  const byGuid = new Map(sectors.map((sector) => [sector.guid, sector]));
  const found = new Map<string, SectorDTO>();
  const problems: string[] = [];
  for (const entry of requested) {
    const named = sectors.filter((sector) => sector.name === entry);
    const sector = byGuid.get(entry) ?? (named.length === 1 ? named[0] : undefined);
    if (!sector) {
      problems.push(
        named.length > 1
          ? `${named.length} sections are named "${entry}"; use the section guid`
          : `the schema has no section "${entry}"`,
      );
    } else if (found.has(sector.guid)) {
      problems.push(`section "${sector.name}" is listed twice`);
    } else {
      found.set(sector.guid, sector);
    }
  }
  if (problems.length > 0) {
    throw new UsageError(
      `Cannot resolve ${problems.length} of ${requested.length} sections:\n  ${problems.join('\n  ')}`,
    );
  }
  return [...found.values()];
}

function styleOf(sector: SectorDTO): Record<string, unknown> {
  if (!sector.labelStyle) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(sector.labelStyle);
  } catch {
    parsed = undefined;
  }
  if (!isRecord(parsed)) {
    throw new UsageError(
      `The label style of "${sector.name}" is not a JSON object: ${sector.labelStyle}`,
    );
  }
  return parsed;
}

export const isLabelShown = (sector: SectorDTO): boolean => styleOf(sector).visible !== false;

export function labelChange(sector: SectorDTO, visible: boolean): LabelChange {
  const style = styleOf(sector);
  const changed = (style.visible !== false) !== visible;
  return {
    sector,
    visible,
    changed,
    labelStyle: changed ? JSON.stringify({ ...style, visible }) : (sector.labelStyle ?? undefined),
  };
}

const PADDED_MODES = new Set(['AUTO', 'SVG']);

export function sectorPayload(sector: SectorDTO): SectorDTO {
  const dto: SectorDTO = {
    id: sector.id,
    levelId: sector.levelId ?? null,
    ga: sector.ga,
    name: sector.name,
    outline: sector.outlineMode === 'SVG' ? sector.outline || '' : '',
    x: sector.x,
    y: sector.y,
    guid: sector.guid,
    transformations: sector.transformations,
    rlLeft: !!sector.rlLeft,
    rlRight: !!sector.rlRight,
    rlCenter: !!sector.rlCenter,
    rlAlignMode: sector.rlAlignMode,
    rowLabelStyle: sector.rowLabelStyle,
    outlineMode: sector.outlineMode,
    titlePosition: sector.titlePosition ?? undefined,
    titleFontScale: sector.titleFontScale ?? undefined,
    labelAnchorX: sector.labelAnchorX,
    labelAnchorY: sector.labelAnchorY,
    labelStyle: sector.labelStyle,
    labelVisible: sector.labelVisible,
    outlineStyle: sector.outlineStyle,
    photos: sector.photos ?? undefined,
  };
  const padding = [
    sector.outlinePaddingTop,
    sector.outlinePaddingRight,
    sector.outlinePaddingBottom,
    sector.outlinePaddingLeft,
  ];
  if (PADDED_MODES.has(sector.outlineMode ?? '') && padding.some((value) => value != null)) {
    dto.outlinePaddingTop = sector.outlinePaddingTop;
    dto.outlinePaddingRight = sector.outlinePaddingRight;
    dto.outlinePaddingBottom = sector.outlinePaddingBottom;
    dto.outlinePaddingLeft = sector.outlinePaddingLeft;
    dto.outlineSimplifiedMode = sector.outlineSimplifiedMode;
  }
  return dto;
}

export function labelsPayload(current: SeatmapDTO, changes: readonly LabelChange[]): SeatmapDTO {
  return {
    seats: [],
    sectors: changes
      .filter((change) => change.changed)
      .map((change) => sectorPayload({ ...change.sector, labelStyle: change.labelStyle })),
    rows: [],
    venueShape: current.venueShape ?? null,
    guideBindingVersion: 1,
    shapes: current.shapes ?? [],
    clientViewBox: current.clientViewBox,
  };
}

const withoutLabelStyle = (sector: SectorDTO): string =>
  JSON.stringify({ ...sector, labelStyle: undefined });

export function labelProblems(
  before: SeatmapDTO,
  saved: SeatmapDTO,
  changes: readonly LabelChange[],
): string[] {
  const problems: string[] = [];
  const savedByGuid = new Map(saved.sectors.map((sector) => [sector.guid, sector]));
  const listed = new Map(changes.map((change) => [change.sector.guid, change]));
  for (const sector of before.sectors) {
    const after = savedByGuid.get(sector.guid);
    const change = listed.get(sector.guid);
    if (!after) {
      problems.push(`"${sector.name}" is missing after the save`);
    } else if (!change) {
      if (JSON.stringify(after) !== JSON.stringify(sector)) {
        problems.push(`"${sector.name}" changed, though it was not listed`);
      }
    } else if (isLabelShown(after) !== change.visible) {
      problems.push(`"${sector.name}": the label is still ${change.visible ? 'hidden' : 'shown'}`);
    } else if (withoutLabelStyle(after) !== withoutLabelStyle(sector)) {
      problems.push(`"${sector.name}": more than the label style changed`);
    }
  }
  for (const key of ['sectors', 'rows', 'seats'] as const) {
    if (saved[key].length !== before[key].length) {
      problems.push(`${key}: ${before[key].length} before the save, ${saved[key].length} after`);
    }
  }
  const bound = (seatmap: SeatmapDTO): number =>
    seatmap.vectorBackground?.svg ? boundSections(seatmap.vectorBackground.svg).size : 0;
  if (bound(saved) !== bound(before)) {
    problems.push(`bound artwork shapes: ${bound(before)} before the save, ${bound(saved)} after`);
  }
  return problems;
}
