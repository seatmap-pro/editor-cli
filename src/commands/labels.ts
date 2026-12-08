import { readFileSync, writeFileSync } from 'node:fs';
import { boolOption, positionalNumber, stringOption } from '../cli/args.js';
import { CliError, EXIT_FAILURE, UsageError } from '../cli/errors.js';
import { dim, emitJson, info, isJsonMode, output, success } from '../cli/output.js';
import {
  isLabelShown,
  labelChange,
  labelProblems,
  labelsPayload,
  parseSectionList,
  resolveSections,
} from '../schema/sectionLabels.js';
import { authenticatedContext } from './context.js';
import { confirmWrite, fetchSeatmap, saveSeatmap, writeBackup } from './schemaSave.js';

const LABEL_OPTIONS = {
  hide: { type: 'boolean' as const },
  show: { type: 'boolean' as const },
  ga: { type: 'boolean' as const },
  'dry-run': { type: 'boolean' as const },
  backup: { type: 'string' as const },
  out: { type: 'string' as const },
};

export async function labelsCommand(argv: readonly string[]): Promise<void> {
  const context = authenticatedContext(argv, LABEL_OPTIONS);
  const schemaId = positionalNumber(context.positionals, 1, 'schemaId');
  if (schemaId <= 0) throw new UsageError('<schemaId> must be a positive integer');
  const hide = boolOption(context.values, 'hide');
  if (hide === boolOption(context.values, 'show')) {
    throw new UsageError('Give exactly one of --hide or --show');
  }
  const file = context.positionals[2];
  const everyGa = boolOption(context.values, 'ga');
  if (!file === !everyGa) {
    throw new UsageError('Give either a sections file or --ga, not both');
  }

  const current = await fetchSeatmap(context, schemaId);
  const requested = file
    ? parseSectionList(readFileSync(file, 'utf8'), file)
    : current.sectors.filter((sector) => sector.ga).map((sector) => sector.guid);
  if (requested.length === 0) throw new UsageError(`Schema ${schemaId} has no GA sections`);
  const changes = resolveSections(requested, current.sectors).map((sector) =>
    labelChange(sector, !hide),
  );
  const payload = labelsPayload(current, changes);
  const out = stringOption(context.values, 'out');
  if (out) writeFileSync(out, `${JSON.stringify(payload, null, 2)}\n`);

  const changing = changes.filter((change) => change.changed).length;
  const verb = hide ? 'hide' : 'show';
  if (!isJsonMode()) {
    output(changes, [
      { header: 'SECTION', value: (change) => change.sector.name },
      { header: 'KIND', value: (change) => (change.sector.ga ? 'GA' : 'seated') },
      { header: 'NOW', value: (change) => (isLabelShown(change.sector) ? 'shown' : 'hidden') },
      { header: 'ACTION', value: (change) => (change.changed ? verb : 'keep') },
    ]);
    info(dim(`${changing} to ${verb}, ${changes.length - changing} unchanged`));
  }

  const summary = { schemaId, visible: !hide, change: changing, keep: changes.length - changing };
  if (boolOption(context.values, 'dry-run') || changing === 0) {
    if (isJsonMode()) emitJson({ ...summary, saved: false });
    else if (changing === 0) info('Nothing to change.');
    return;
  }

  await confirmWrite(
    context,
    `${verb} section labels in schema ${schemaId}`,
    `${hide ? 'Hide' : 'Show'} the label of ${changing} sections of schema ${schemaId} on ${context.target.baseUrl}?`,
  );
  const backup = writeBackup(context, schemaId, current);
  const saved = await saveSeatmap(
    context,
    schemaId,
    payload,
    `The schema as it was is in ${backup}.`,
  );
  const problems = labelProblems(current, saved, changes);
  if (isJsonMode()) {
    emitJson({ ...summary, saved: true, backup, problems });
    if (problems.length > 0) {
      throw new CliError('Saved schema does not read back as expected', EXIT_FAILURE);
    }
    return;
  }
  if (problems.length > 0) {
    throw new CliError(
      `Saved, but the schema does not read back as expected:\n  ${problems.join('\n  ')}`,
      EXIT_FAILURE,
      `The schema as it was is in ${backup}.`,
    );
  }
  success(`${hide ? 'Hid' : 'Showed'} the label of ${changing} sections in schema ${schemaId}`);
  info(`Backup  ${backup}`);
  info(dim(`Undo    the same command with --${hide ? 'show' : 'hide'}`));
}
