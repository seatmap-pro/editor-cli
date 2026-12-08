import { readFileSync, writeFileSync } from 'node:fs';
import { boolOption, positional, positionalNumber, stringOption } from '../cli/args.js';
import { CliError, EXIT_FAILURE, UsageError } from '../cli/errors.js';
import { dim, emitJson, info, isJsonMode, output, success } from '../cli/output.js';
import { bindArtwork, boundSections, withViewBox } from '../schema/binding.js';
import type { SectionBinding } from '../schema/binding.js';
import { authenticatedContext } from './context.js';
import type { CommandContext } from './context.js';
import { confirmWrite, fetchSeatmap, saveSeatmap as save, writeBackup } from './schemaSave.js';
import type {
  ClientViewBox,
  SeatmapDTO,
  SectorDTO,
  VectorBackgroundDTO,
  ViewBox,
} from '../api/types.js';

const BIND_OPTIONS = {
  'dry-run': { type: 'boolean' as const },
  backup: { type: 'string' as const },
  restore: { type: 'string' as const },
  out: { type: 'string' as const },
};

export interface RequestedBinding {
  element: string;
  section: string;
}

export interface ResolvedBinding extends SectionBinding {
  name: string;
  ga: boolean;
}

type Composite = VectorBackgroundDTO & { svg: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseBindings(text: string, source: string): RequestedBinding[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`${source} is not valid JSON: ${(error as Error).message}`);
  }
  const entries: unknown[] = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed)
      ? Object.entries(parsed).map(([element, section]) => ({ element, section }))
      : [];
  if (entries.length === 0) {
    throw new UsageError(
      `${source} lists no bindings`,
      'Expected {"<element id>": "<section name or guid>"} or [{"element": "...", "section": "..."}].',
    );
  }
  const seen = new Set<string>();
  return entries.map((entry, index) => {
    const element = isRecord(entry) ? entry.element : undefined;
    const section = isRecord(entry) ? entry.section : undefined;
    if (typeof element !== 'string' || typeof section !== 'string' || !element || !section) {
      throw new UsageError(
        `${source}: entry ${index + 1} needs a non-empty "element" and "section"`,
      );
    }
    if (seen.has(element)) throw new UsageError(`${source}: element ${element} is listed twice`);
    seen.add(element);
    return { element, section };
  });
}

export function resolveBindings(
  requested: readonly RequestedBinding[],
  sectors: readonly SectorDTO[],
): ResolvedBinding[] {
  const byGuid = new Map(sectors.map((sector) => [sector.guid, sector]));
  const byName = new Map<string, SectorDTO[]>();
  for (const sector of sectors)
    byName.set(sector.name, [...(byName.get(sector.name) ?? []), sector]);

  const problems: string[] = [];
  const claimed = new Map<string, string>();
  const resolved = requested.map(({ element, section }) => {
    const named = byName.get(section) ?? [];
    const sector = byGuid.get(section) ?? (named.length === 1 ? named[0] : undefined);
    if (!sector) {
      problems.push(
        named.length > 1
          ? `${element}: ${named.length} sections are named "${section}"; use the section guid`
          : `${element}: the schema has no section "${section}"`,
      );
      return undefined;
    }
    const earlier = claimed.get(sector.guid);
    if (earlier) problems.push(`${element}: section "${sector.name}" is also given to ${earlier}`);
    claimed.set(sector.guid, element);
    return { element, section: sector.guid, name: sector.name, ga: sector.ga };
  });
  if (problems.length > 0) {
    throw new UsageError(
      `Cannot resolve ${problems.length} of ${requested.length} bindings:\n  ${problems.join('\n  ')}`,
    );
  }
  return resolved as ResolvedBinding[];
}

export const viewBoxOf = (clientViewBox?: ClientViewBox): ViewBox | undefined =>
  clientViewBox
    ? {
        x: clientViewBox.x,
        y: clientViewBox.y,
        width: clientViewBox.width,
        height: clientViewBox.height,
      }
    : undefined;

export function underlayPayload(
  current: SeatmapDTO,
  vectorBackground: VectorBackgroundDTO,
): SeatmapDTO {
  return {
    sectors: [],
    rows: [],
    seats: [],
    shapes: current.shapes ?? [],
    clientViewBox: current.clientViewBox,
    venueShape: current.venueShape ?? null,
    guideBindingVersion: 1,
    vectorBackground,
  };
}

function compositeOf(seatmap: SeatmapDTO, schemaId: number): Composite {
  const background = seatmap.vectorBackground;
  if (!background?.svg) {
    throw new UsageError(
      `Schema ${schemaId} has no underlay artwork to bind.`,
      'Upload an SVG underlay in the editor and save the schema first.',
    );
  }
  return { ...background, svg: background.svg };
}

export function savedProblems(
  before: SeatmapDTO,
  saved: SeatmapDTO,
  bindings: readonly ResolvedBinding[],
): string[] {
  const problems: string[] = [];
  const background = saved.vectorBackground;
  const artwork = background?.svg ? boundSections(background.svg) : new Map<string, string>();
  const outline = background?.outlineSvg
    ? boundSections(background.outlineSvg)
    : new Map<string, string>();
  for (const binding of bindings) {
    if (artwork.get(binding.element) !== binding.section) {
      problems.push(`${binding.element} is not bound to "${binding.name}" in the saved artwork`);
    } else if (outline.get(binding.element) !== binding.section) {
      problems.push(`${binding.element} is missing from the saved outline layer`);
    }
  }
  for (const key of ['sectors', 'rows', 'seats'] as const) {
    if (saved[key].length !== before[key].length) {
      problems.push(`${key}: ${before[key].length} before the save, ${saved[key].length} after`);
    }
  }
  return problems;
}

const undoHint = (schemaId: number, backup: string): string =>
  `Undo with: seatmap schemas bind ${schemaId} --restore ${backup}`;

function reportSaved(schemaId: number, total: number, backup: string, problems: string[]): void {
  if (problems.length > 0) {
    throw new CliError(
      `Saved, but the schema does not read back as expected:\n  ${problems.join('\n  ')}`,
      EXIT_FAILURE,
      undoHint(schemaId, backup),
    );
  }
  info(`Bound   ${total} artwork shapes in total`);
  info(`Backup  ${backup}`);
  info(dim(`Undo    seatmap schemas bind ${schemaId} --restore ${backup}`));
}

export function onClientViewBox(
  background: VectorBackgroundDTO,
  from: ClientViewBox | undefined,
  to: ClientViewBox | undefined,
): VectorBackgroundDTO {
  const viewBox = viewBoxOf(to);
  if (!viewBox || JSON.stringify(viewBox) === JSON.stringify(viewBoxOf(from))) return background;
  return {
    ...background,
    svg: background.svg && withViewBox(background.svg, viewBox),
    outlineSvg: background.outlineSvg && withViewBox(background.outlineSvg, viewBox),
  };
}

async function restoreUnderlay(context: CommandContext, schemaId: number, file: string) {
  const backup = JSON.parse(readFileSync(file, 'utf8')) as SeatmapDTO;
  if (!backup.vectorBackground?.backgroundSvg) {
    throw new UsageError(`${file} holds no underlay to put back.`);
  }
  const current = await fetchSeatmap(context, schemaId);
  const guids = (seatmap: SeatmapDTO) => [...(seatmap.sectors ?? []).map((s) => s.guid)].sort();
  if (guids(backup).length === 0) {
    throw new UsageError(`${file} lists no sections to match against schema ${schemaId}.`);
  }
  if (JSON.stringify(guids(backup)) !== JSON.stringify(guids(current))) {
    throw new UsageError(
      `The sections in ${file} differ from those of schema ${schemaId}.`,
      'Restore a backup only into the schema it was taken from.',
    );
  }
  const restored = onClientViewBox(
    backup.vectorBackground,
    backup.clientViewBox,
    current.clientViewBox,
  );
  const count = (svg?: string) => (svg ? boundSections(svg).size : 0);
  const bound = { now: count(current.vectorBackground?.svg), backup: count(restored.svg) };
  info(`Schema ${schemaId} has ${bound.now} bound shapes; ${file} has ${bound.backup}.`);
  if (boolOption(context.values, 'dry-run')) {
    if (isJsonMode()) emitJson({ schemaId, bound, saved: false });
    return;
  }

  await confirmWrite(
    context,
    `restore the underlay of schema ${schemaId}`,
    `Replace the underlay of schema ${schemaId} on ${context.target.baseUrl} with the one in ${file}?`,
  );
  const before = writeBackup(context, schemaId, current);
  const undo = undoHint(schemaId, before);
  const saved = await save(context, schemaId, underlayPayload(current, restored), undo);
  const same = saved.vectorBackground?.svg === restored.svg;
  if (isJsonMode()) emitJson({ schemaId, bound, saved: true, restored: same, backup: before });
  if (!same) {
    throw new CliError(
      'Saved, but the stored artwork differs from the backup.',
      EXIT_FAILURE,
      undo,
    );
  }
  if (isJsonMode()) return;
  success(`Put back the underlay from ${file} (${bound.backup} bound shapes)`);
  info(`Backup  ${before}`);
}

export async function bindCommand(argv: readonly string[]): Promise<void> {
  const context = authenticatedContext(argv, BIND_OPTIONS);
  const schemaId = positionalNumber(context.positionals, 1, 'schemaId');
  if (schemaId <= 0) throw new UsageError('<schemaId> must be a positive integer');
  const restore = stringOption(context.values, 'restore');
  if (restore) return restoreUnderlay(context, schemaId, restore);

  const file = positional(context.positionals, 2, 'bindings-file');
  const requested = parseBindings(readFileSync(file, 'utf8'), file);
  const current = await fetchSeatmap(context, schemaId);
  const composite = compositeOf(current, schemaId);
  const bindings = resolveBindings(requested, current.sectors);
  const before = boundSections(composite.svg);
  const artwork = bindArtwork(composite.svg, bindings, viewBoxOf(current.clientViewBox));
  const payload = underlayPayload(current, {
    ...composite,
    svg: artwork.svg,
    backgroundSvg: artwork.backgroundSvg ?? composite.backgroundSvg,
    outlineSvg: artwork.outlineSvg,
  });
  const out = stringOption(context.values, 'out');
  if (out) writeFileSync(out, `${JSON.stringify(payload, null, 2)}\n`);

  const sectors = new Map(current.sectors.map((sector) => [sector.guid, sector]));
  const nameOf = (guid?: string): string => (guid ? (sectors.get(guid)?.name ?? guid) : '-');
  const rows = [
    ...bindings.map(({ element, section, name, ga }) => {
      const now = before.get(element);
      const action = now === section ? 'keep' : now ? 'rebind' : 'bind';
      return { element, name, ga, now: nameOf(now), action };
    }),
    ...artwork.released.map((element) => {
      const now = before.get(element);
      const ga = now ? (sectors.get(now)?.ga ?? false) : false;
      return { element, name: '-', ga, now: nameOf(now), action: 'unbind' };
    }),
  ];
  const total = boundSections(artwork.svg).size;
  const summary = {
    schemaId,
    bind: artwork.bound,
    keep: artwork.unchanged,
    unbind: artwork.released,
    total,
  };
  if (!isJsonMode()) {
    output(rows, [
      { header: 'ELEMENT', value: (row) => row.element },
      { header: 'SECTION', value: (row) => row.name },
      { header: 'KIND', value: (row) => (row.ga ? 'GA' : 'seated') },
      { header: 'NOW', value: (row) => row.now },
      { header: 'ACTION', value: (row) => row.action },
    ]);
    info(
      dim(
        `${artwork.bound.length} to bind, ${artwork.unchanged.length} unchanged, ${artwork.released.length} to unbind; ${total} bound after the save`,
      ),
    );
  }

  const changed = artwork.bound.length + artwork.released.length > 0;
  if (boolOption(context.values, 'dry-run') || !changed) {
    if (isJsonMode()) emitJson({ ...summary, saved: false });
    else if (!changed) info('Nothing to change.');
    return;
  }

  const released = artwork.released.length
    ? ` ${artwork.released.length} other shapes lose their binding.`
    : '';
  await confirmWrite(
    context,
    `bind artwork shapes in schema ${schemaId}`,
    `Bind ${artwork.bound.length} artwork shapes to sections of schema ${schemaId} on ${context.target.baseUrl}?${released}`,
  );
  const backup = writeBackup(context, schemaId, current);
  const saved = await save(context, schemaId, payload, undoHint(schemaId, backup));
  const problems = savedProblems(current, saved, bindings);
  if (isJsonMode()) {
    emitJson({ ...summary, saved: true, backup, problems });
    if (problems.length > 0)
      throw new CliError('Saved schema does not read back as expected', EXIT_FAILURE);
    return;
  }
  success(`Bound ${artwork.bound.length} artwork shapes in schema ${schemaId}`);
  reportSaved(schemaId, total, backup, problems);
}
