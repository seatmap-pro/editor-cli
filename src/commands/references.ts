import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import type { SchemaReferenceDTO } from '../api/types.js';
import { positional, positionalNumber, requiredString } from '../cli/args.js';
import { confirm } from '../cli/confirm.js';
import { CliError, EXIT_FAILURE, UsageError, describeError } from '../cli/errors.js';
import { emitJson, isJsonMode, output, success } from '../cli/output.js';
import { assertMutationAllowed } from '../config/guards.js';
import { authenticatedContext } from './context.js';

const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
const CONTENT_TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.pdf': 'application/pdf',
};

interface UploadOutcome {
  file: string;
  uploaded: boolean;
  reference?: SchemaReferenceDTO;
  error?: string;
}

function validateFile(file: string): string {
  const contentType = CONTENT_TYPES[extname(file).toLowerCase()];
  if (!contentType) throw new UsageError(`${file}: expected an SVG, PNG, JPEG, or PDF file`);
  const stat = statSync(file);
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_REFERENCE_BYTES) {
    throw new UsageError(`${file}: reference files must contain 1 byte to 20 MB`);
  }
  return contentType;
}

export async function referencesCommand(argv: readonly string[]): Promise<void> {
  const action = argv[0] ?? 'list';
  if (!['list', 'upload', 'download', 'delete', 'remove'].includes(action)) {
    throw new UsageError(
      `Unknown subcommand "seatmap schemas references ${action}"`,
      'Available: list, upload, download, delete',
    );
  }
  const context = authenticatedContext(argv, { out: { type: 'string' } });
  const schemaId = positionalNumber(context.positionals, 1, 'schemaId');
  if (schemaId <= 0) throw new UsageError('<schemaId> must be a positive integer');
  const base = `/api/schemas/${schemaId}/references`;

  if (action === 'list') {
    if (context.positionals.length !== 2) throw new UsageError('Expected list <schemaId>');
    const references = await context.client.getJson<SchemaReferenceDTO[]>(base);
    output(references, [
      { header: 'ID', value: (reference) => reference.id },
      { header: 'FILE', value: (reference) => reference.fileName },
      { header: 'TYPE', value: (reference) => reference.contentType },
      { header: 'BYTES', value: (reference) => String(reference.size) },
    ]);
    return;
  }

  if (action === 'upload') {
    const files = context.positionals.slice(2);
    if (files.length === 0) throw new UsageError('Expected upload <schemaId> <file...>');
    assertMutationAllowed({
      baseUrl: context.target.baseUrl,
      action: `upload references to schema ${schemaId}`,
      force: context.force,
    });
    const prepared = files.map((file) => ({ file, contentType: validateFile(file) }));
    const outcomes: UploadOutcome[] = [];
    for (const { file, contentType } of prepared) {
      try {
        const bytes = readFileSync(file);
        if (bytes.length === 0 || bytes.length > MAX_REFERENCE_BYTES) {
          throw new UsageError(`${file}: reference files must contain 1 byte to 20 MB`);
        }
        const form = new FormData();
        form.append('file', new Blob([bytes], { type: contentType }), basename(file));
        const reference = await context.client.postForm<SchemaReferenceDTO>(base, form);
        outcomes.push({ file, uploaded: true, reference });
      } catch (error) {
        outcomes.push({ file, uploaded: false, error: describeError(error) });
      }
    }
    output(outcomes, [
      { header: 'FILE', value: (row) => row.file },
      { header: 'UPLOADED', value: (row) => (row.uploaded ? 'yes' : 'no') },
      { header: 'ID / ERROR', value: (row) => row.reference?.id ?? row.error ?? '' },
    ]);
    const failed = outcomes.filter((row) => !row.uploaded);
    if (failed.length) {
      throw new CliError(
        `${failed.length} of ${files.length} reference uploads failed`,
        EXIT_FAILURE,
      );
    }
    return;
  }

  if (context.positionals.length !== 3) {
    throw new UsageError(`Expected ${action} <schemaId> <referenceId>`);
  }
  const id = positional(context.positionals, 2, 'referenceId');
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    throw new UsageError('<referenceId> must be a UUID from "schemas references list"');
  }
  if (action === 'download') {
    const out = requiredString(context.values, 'out');
    const bytes = await context.client.getBytes(`${base}/${id}/file`, { accept: '*/*' });
    writeFileSync(out, bytes, { flag: 'wx', mode: 0o600 });
    if (isJsonMode()) emitJson({ id, file: out, bytes: bytes.length });
    else success(`Wrote ${bytes.length} bytes to ${out}`);
    return;
  }

  assertMutationAllowed({
    baseUrl: context.target.baseUrl,
    action: `delete reference ${id} from schema ${schemaId}`,
    force: context.force,
  });
  await confirm({
    question: `Delete reference ${id} from schema ${schemaId} on ${context.target.baseUrl}?`,
    assumeYes: context.yes,
  });
  await context.client.delete(`${base}/${id}`);
  if (isJsonMode()) emitJson({ id, deleted: true });
  else success(`Deleted reference ${id} from schema ${schemaId}`);
}
