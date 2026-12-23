import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { confirm } from '../cli/confirm.js';
import { configureOutput } from '../cli/output.js';
import { saveProfile } from '../config/profiles.js';
import { schemasCommand } from './schemas.js';

vi.mock('../cli/confirm.js', () => ({ confirm: vi.fn() }));

const EDITOR = 'https://editor.staging.example.com';

let dir: string;
let out: string;

function serve(body: object): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: { method?: string } = {}) =>
      init.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify(body)),
    ),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-schemas-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
  for (const name of ['SEATMAP_PROFILE', 'SEATMAP_API_URL', 'SEATMAP_TOKEN']) {
    delete process.env[name];
  }
  saveProfile('staging', { baseUrl: EDITOR, token: 'access', orgId: 7 });
  vi.mocked(confirm).mockReset().mockResolvedValue(undefined);
  out = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
});

afterEach(() => {
  configureOutput({ json: false, verbose: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.SEATMAP_CLI_CONFIG;
  rmSync(dir, { recursive: true, force: true });
});

describe('seatmap schemas', () => {
  it('names every schema on a line of its own before it deletes them', async () => {
    serve({ id: 42, name: 'Main hall\n  43 "Another' });

    await schemasCommand(['delete', '42', '--venue', '5']);

    const { question } = vi.mocked(confirm).mock.calls[0]![0];
    expect(question.split('\n').slice(1)).toEqual(['  42 "Main hall   43 "Another"']);
  });

  it('exports a seat map without raw control characters', async () => {
    const seatmap = { id: 42, sectors: [{ id: 1, name: 'A\u009b1m\u001b[2K' }], seats: [] };
    serve(seatmap);

    await schemasCommand(['export', '42']);

    expect(out.replaceAll('\n', '')).not.toMatch(/\p{Cc}/u);
    expect(JSON.parse(out)).toEqual(seatmap);
  });
});
