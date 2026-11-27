import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadUnderlay, readSpecFile } from './load.js';
import type { BuildSpec } from './spec.js';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>';
const SPEC: BuildSpec = { schema: { name: 'Hall' }, sections: [], shapes: [] };
let dir: string;
let root: string;
let outside: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-load-'));
  root = join(dir, 'allowed');
  outside = join(dir, 'outside');
  mkdirSync(root);
  mkdirSync(outside);
  for (const folder of [root, outside]) {
    writeFileSync(join(folder, 'spec.json'), JSON.stringify(SPEC));
    writeFileSync(join(folder, 'floor.svg'), SVG);
  }
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('canonical path containment', () => {
  it.each(['file', 'directory'])('refuses a spec through an external %s symlink', async (kind) => {
    const link = join(root, kind === 'file' ? 'linked.json' : 'linked');
    symlinkSync(kind === 'file' ? join(outside, 'spec.json') : outside, link);
    const path = kind === 'file' ? link : join(link, 'spec.json');

    await expect(readSpecFile(path, { containWithin: root })).rejects.toThrow(/refused/);
  });

  it.each(['file', 'directory'])('refuses an underlay through an external %s symlink', (kind) => {
    const link = join(root, kind === 'file' ? 'linked.svg' : 'linked');
    symlinkSync(kind === 'file' ? join(outside, 'floor.svg') : outside, link);
    const file = kind === 'file' ? 'linked.svg' : 'linked/floor.svg';

    expect(() =>
      loadUnderlay({ ...SPEC, underlay: { file } }, 'inline', {
        baseDir: root,
        containWithin: root,
      }),
    ).toThrow(/refused/);
  });

  it('accepts internal symlinks when the root is itself a symlink', async () => {
    const alias = join(dir, 'root-alias');
    symlinkSync(root, alias);
    symlinkSync(join(root, 'spec.json'), join(root, 'linked.json'));
    symlinkSync(join(root, 'floor.svg'), join(root, 'linked.svg'));

    await expect(
      readSpecFile(join(alias, 'linked.json'), { containWithin: alias }),
    ).resolves.toEqual(SPEC);
    expect(
      loadUnderlay({ ...SPEC, underlay: { file: 'linked.svg' } }, 'inline', {
        baseDir: alias,
        containWithin: alias,
      }).underlay?.svg,
    ).toBe(SVG);
  });

  it('accepts a contained filename beginning with two dots', async () => {
    const path = join(root, '..spec.json');
    writeFileSync(path, JSON.stringify(SPEC));
    await expect(readSpecFile(path, { containWithin: root })).resolves.toEqual(SPEC);
  });

  it('keeps unrestricted CLI symlinks usable', async () => {
    const path = join(root, 'linked.json');
    symlinkSync(join(outside, 'spec.json'), path);
    await expect(readSpecFile(path)).resolves.toEqual(SPEC);
  });
});
