import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve as resolvePath, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringOption } from '../cli/args.js';
import type { OptionValues } from '../cli/args.js';
import { CliError } from '../cli/errors.js';
import { emitJson, info, isJsonMode, success } from '../cli/output.js';
import { packageVersion } from '../cli/version.js';
import { BUNDLE_ENTRY_POINT, BUNDLE_ICON, bundleManifest } from '../mcp/bundleManifest.js';
import { zipArchive } from '../mcp/zip.js';
import type { ZipEntry } from '../mcp/zip.js';

const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ICON_SOURCE = 'assets/connector-icon.png';
const COMPILED_DIRECTORY = 'dist';
const DOCUMENTS = ['README.md', 'LICENSE'];

function json(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function compiledFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith('.map'))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

export function bundleEntries(packageRoot: string, version: string): ZipEntry[] {
  const inPackage = (path: string): string => join(packageRoot, path);

  if (!existsSync(inPackage(BUNDLE_ENTRY_POINT))) {
    throw new CliError(
      `${BUNDLE_ENTRY_POINT} is missing from ${packageRoot}.`,
      1,
      'Build the package first with "yarn build".',
    );
  }

  const entries: ZipEntry[] = [
    { name: 'manifest.json', data: json(bundleManifest(version)) },
    {
      name: 'package.json',
      data: json({ name: 'seatmap-editor-connector', version, private: true, type: 'module' }),
    },
    { name: BUNDLE_ICON, data: readFileSync(inPackage(ICON_SOURCE)) },
  ];

  for (const document of DOCUMENTS) {
    if (existsSync(inPackage(document))) {
      entries.push({ name: document, data: readFileSync(inPackage(document)) });
    }
  }

  for (const file of compiledFiles(inPackage(COMPILED_DIRECTORY))) {
    entries.push({
      name: relative(packageRoot, file).split(sep).join('/'),
      data: readFileSync(file),
    });
  }

  return entries;
}

export function bundleCommand(values: OptionValues): void {
  const version = packageVersion();
  const file = resolvePath(stringOption(values, 'out') ?? `seatmap-editor-${version}.mcpb`);
  const entries = bundleEntries(PACKAGE_ROOT, version);

  writeFileSync(file, zipArchive(entries));

  if (isJsonMode()) {
    emitJson({ file, version, files: entries.length });
    return;
  }

  success(`Wrote ${file}`);
  info('Open the file with Claude Desktop to install the connector.');
}
