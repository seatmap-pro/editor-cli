import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UsageError } from '../cli/errors.js';
import { mcpCommand } from './mcp.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-mcp-'));
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('mcp bundle', () => {
  it.each([
    ['--profile', 'stage'],
    ['--url', 'https://editor.example.test'],
    ['--org', '4'],
    ['--root', '.'],
    ['--allow-write'],
    ['--keep-alive'],
  ])('refuses %s, which is set in Claude Desktop instead', async (option, ...value) => {
    const command = mcpCommand(['bundle', '--out', join(dir, 'a.mcpb'), option, ...value]);

    await expect(command).rejects.toBeInstanceOf(UsageError);
    await expect(command).rejects.toThrow(option);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('mcp', () => {
  it('refuses a subcommand it does not have', async () => {
    await expect(mcpCommand(['bundel'])).rejects.toThrow(/Unknown subcommand "bundel"/);
  });
});
