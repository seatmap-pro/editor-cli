import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CliError } from '../cli/errors.js';
import { BUNDLE_ENTRY_POINT } from '../mcp/bundleManifest.js';
import { bundleEntries } from './mcpBundle.js';

let root: string;

function put(path: string, content: string): void {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'seatmap-cli-bundle-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function builtPackage(): void {
  put(BUNDLE_ENTRY_POINT, 'entry');
  put('dist/main.js', 'main');
  put('dist/main.js.map', 'map');
  put('dist/schema/spec.js', 'spec');
  put('assets/connector-icon.png', 'png');
  put('LICENSE', 'MIT');
  put('src/main.ts', 'source');
}

describe('bundleEntries', () => {
  it('packs the manifest, the icon, the licence and the compiled code', () => {
    builtPackage();

    const names = bundleEntries(root, '1.2.3').map((entry) => entry.name);

    expect(names).toEqual([
      'manifest.json',
      'package.json',
      'icon.png',
      'LICENSE',
      'dist/main.js',
      'dist/mcp/bundleEntry.js',
      'dist/schema/spec.js',
    ]);
  });

  it('leaves out source maps and sources', () => {
    builtPackage();

    const names = bundleEntries(root, '1.2.3').map((entry) => entry.name);

    expect(names.some((name) => name.endsWith('.map'))).toBe(false);
    expect(names.some((name) => name.startsWith('src/'))).toBe(false);
  });

  it('writes the version into the manifest and marks the code as ES modules', () => {
    builtPackage();

    const entries = bundleEntries(root, '1.2.3');
    const read = (name: string): Record<string, unknown> =>
      JSON.parse(
        entries.find((entry) => entry.name === name)?.data.toString('utf8') ?? '{}',
      ) as Record<string, unknown>;

    expect(read('manifest.json')['version']).toBe('1.2.3');
    expect(read('package.json')).toMatchObject({ version: '1.2.3', type: 'module' });
  });

  it('asks for a build when the compiled entry point is missing', () => {
    put('assets/connector-icon.png', 'png');

    expect(() => bundleEntries(root, '1.2.3')).toThrow(CliError);
    expect(() => bundleEntries(root, '1.2.3')).toThrow(/bundleEntry\.js is missing/);
  });
});
