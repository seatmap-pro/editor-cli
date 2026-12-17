import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveProfile } from '../config/profiles.js';
import { createHandler } from './server.js';
import { storedSlot } from './sessions.js';

const STAGE = 'https://editor.example.test';
const LIVE = 'https://live.example.test';

const SPEC = {
  venue: { name: 'Hall' },
  schema: { name: 'Main' },
  sections: [{ name: 'A', type: 'grid', position: { x: 0, y: 0 }, rows: 1, seatsPerRow: 2 }],
};

const ANSWERS: Record<string, unknown> = {
  'GET /api/venues/': { content: [] },
  'POST /api/venues/': { id: 11 },
  'POST /api/venues/11/schemas/': { id: 21 },
  'PUT /api/seatmap/21/': {},
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-build-target-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
  process.env.SEATMAP_CLI_PRODUCTION_HOSTS = 'live.example.test';
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SEATMAP_CLI_CONFIG;
  delete process.env.SEATMAP_CLI_PRODUCTION_HOSTS;
  rmSync(dir, { recursive: true, force: true });
});

describe('a build', () => {
  it('stays on the instance it was allowed on when its profile is re-pointed meanwhile', async () => {
    saveProfile('stage', { baseUrl: STAGE, token: 'access' });
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (address: string, init: { method: string }) => {
      const url = new URL(address);
      const request = `${init.method} ${url.pathname}`;
      sent.push(`${url.origin} ${request}`);
      if (sent.length === 1) saveProfile('stage', { baseUrl: LIVE, token: 'live-access' });
      return new Response(JSON.stringify(ANSWERS[request]));
    });
    const handle = createHandler({
      slots: [storedSlot('stage')],
      allowWrite: true,
      keepAlive: false,
      root: dir,
    });

    const response = await handle({
      id: 1,
      method: 'tools/call',
      params: { name: 'seatmap_build', arguments: { spec: SPEC } },
    });

    expect(response?.result).toMatchObject({ isError: false });
    expect(sent).toEqual(Object.keys(ANSWERS).map((request) => `${STAGE} ${request}`));
  });
});
