import { writeFileSync } from 'node:fs';
import { boolOption, positionalNumber, stringOption } from '../cli/args.js';
import { UsageError } from '../cli/errors.js';
import { dim, emitJson, info, isJsonMode, table } from '../cli/output.js';
import { mapArtwork } from '../schema/mapping.js';
import type { MappedShape, MappingStatus } from '../schema/mapping.js';
import { authenticatedContext } from './context.js';
import type { SeatmapDTO } from '../api/types.js';

const MAP_OPTIONS = {
  out: { type: 'string' as const },
  loose: { type: 'boolean' as const },
};

const STATUSES: readonly MappingStatus[] = ['ok', 'name-only', 'seats-only', 'check', 'none'];

export function bindingsFor(rows: readonly MappedShape[], loose: boolean): Record<string, string> {
  const accepted = new Set<MappingStatus>(loose ? ['ok', 'name-only', 'seats-only'] : ['ok']);
  const bindings: Record<string, string> = {};
  for (const row of rows) {
    if (row.section && accepted.has(row.status)) bindings[row.element] = row.section.guid;
  }
  return bindings;
}

export function tallyOf(rows: readonly MappedShape[]): Record<MappingStatus, number> {
  const tally = Object.fromEntries(STATUSES.map((status) => [status, 0])) as Record<
    MappingStatus,
    number
  >;
  for (const row of rows) tally[row.status] += 1;
  return tally;
}

const isWorthShowing = (row: MappedShape): boolean =>
  row.status !== 'none' || !!row.label || !!row.note;

export async function mapCommand(argv: readonly string[]): Promise<void> {
  const context = authenticatedContext(argv, MAP_OPTIONS);
  const schemaId = positionalNumber(context.positionals, 1, 'schemaId');
  if (schemaId <= 0) throw new UsageError('<schemaId> must be a positive integer');
  const seatmap = await context.client.getJson<SeatmapDTO>(`/api/seatmap/${schemaId}/`);
  const mapping = mapArtwork(seatmap);
  const bindings = bindingsFor(mapping.rows, boolOption(context.values, 'loose'));
  const out = stringOption(context.values, 'out');
  if (out) writeFileSync(out, `${JSON.stringify(bindings, null, 2)}\n`);
  const tally = tallyOf(mapping.rows);
  const written = Object.keys(bindings).length;

  if (isJsonMode()) {
    emitJson({ schemaId, ...mapping, tally, written: out ? written : 0 });
    return;
  }
  const shown = mapping.rows.filter(isWorthShowing);
  table(shown, [
    { header: 'ELEMENT', value: (row) => row.element },
    { header: 'LABEL', value: (row) => row.label || '-' },
    { header: 'SECTION', value: (row) => row.section?.name ?? '-' },
    { header: 'KIND', value: (row) => (row.section ? (row.section.ga ? 'GA' : 'seated') : '-') },
    { header: 'MATCH', value: (row) => row.match },
    {
      header: 'SEATS',
      value: (row) => (row.section ? `${row.seatsInside}/${row.sectionSeats}` : '-'),
    },
    { header: 'OTHER', value: (row) => String(row.otherSeats) },
    { header: 'STATUS', value: (row) => row.status },
    { header: 'NOTE', value: (row) => row.note ?? '' },
  ]);
  const hidden = mapping.rows.length - shown.length;
  info(
    dim(
      `${mapping.rows.length} shapes with an id: ${STATUSES.map((status) => `${tally[status]} ${status}`).join(', ')}` +
        (hidden > 0 ? `; ${hidden} unlabelled shapes without seats not listed` : ''),
    ),
  );
  if (mapping.shapesWithoutId > 0) {
    info(dim(`${mapping.shapesWithoutId} shapes have no id and cannot be bound.`));
  }
  if (mapping.sectionsWithoutShape.length > 0) {
    info(
      `Sections without a shape (${mapping.sectionsWithoutShape.length}): ${mapping.sectionsWithoutShape
        .map((section) => section.name)
        .join(', ')}`,
    );
  }
  if (out) {
    info(`Wrote ${written} bindings to ${out}`);
    info(dim(`Next    seatmap schemas bind ${schemaId} ${out} --dry-run`));
  }
}
