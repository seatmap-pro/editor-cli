import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { confirm } from '../cli/confirm.js';
import { RefusedError } from '../cli/errors.js';
import { schemasCommand } from './schemas.js';

vi.mock('../cli/confirm.js', () => ({ confirm: vi.fn() }));

const ID = 'b755248a-b1bc-4a67-9a85-4b19d82b6d97';
const reference = {
  id: ID,
  fileName: 'plan.svg',
  contentType: 'image/svg+xml',
  size: 12,
  createdAt: '2026-01-01T00:00:00Z',
};
let directory: string;
let stdout: string[];
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'seatmap-reference-cli-'));
  vi.stubEnv('SEATMAP_CLI_CONFIG', join(directory, 'config.json'));
  vi.stubEnv('SEATMAP_API_URL', 'https://editor.example.com');
  vi.stubEnv('SEATMAP_TOKEN', 'test-token');
  vi.stubEnv('SEATMAP_PROFILE', '');
  vi.stubEnv('SEATMAP_CLI_PRODUCTION_HOSTS', '');
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  vi.mocked(confirm).mockResolvedValue(undefined);
  stdout = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true, force: true });
});

const command = (...args: string[]) => schemasCommand(['references', ...args]);
const jsonResponse = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

function fixture(name: string): string {
  const path = join(directory, name);
  writeFileSync(path, 'sample bytes');
  return path;
}

describe('schemas references', () => {
  it('lists metadata as JSON with authentication and organization scope', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([reference]));
    await command('list', '108', '--org', '7', '--json');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://editor.example.com/api/schemas/108/references?orgId=7',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer test-token' }),
      }),
    );
    expect(JSON.parse(stdout.join(''))).toEqual([reference]);
  });

  it.each([
    ['plan.svg', 'image/svg+xml'],
    ['plan.PNG', 'image/png'],
    ['plan.jpg', 'image/jpeg'],
    ['plan.jpeg', 'image/jpeg'],
    ['plan.pdf', 'application/pdf'],
  ])('uploads %s as authenticated multipart with its content type', async (name, type) => {
    fetchMock.mockResolvedValueOnce(jsonResponse(reference));
    const file = fixture(name);
    await command('upload', '108', file, '--org', '7', '--json');
    const request = fetchMock.mock.calls[0];
    expect(request?.[0]).toBe('https://editor.example.com/api/schemas/108/references?orgId=7');
    expect(request?.[1]?.headers).toEqual({ Accept: '*/*', Authorization: 'Bearer test-token' });
    const form = request?.[1]?.body as FormData;
    const uploaded = form.get('file') as File;
    expect(uploaded.name).toBe(name);
    expect(uploaded.type).toBe(type);
    expect(await uploaded.text()).toBe('sample bytes');
    expect(JSON.parse(stdout.join(''))).toEqual([{ file, uploaded: true, reference }]);
  });

  it('reports successes and failures in a batch without retrying failed writes', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(reference))
      .mockResolvedValueOnce(jsonResponse({ error: 'storage unavailable' }, 503))
      .mockResolvedValueOnce(jsonResponse(reference));
    const files = [fixture('one.svg'), fixture('two.png'), fixture('three.pdf')];
    await expect(command('upload', '108', ...files, '--json')).rejects.toThrow(
      '1 of 3 reference uploads failed',
    );
    const result = JSON.parse(stdout.join('')) as { uploaded: boolean }[];
    expect(result.map((row) => row.uploaded)).toEqual([true, false, true]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each(['unsupported.txt', 'empty.svg', 'oversized.pdf'])(
    'rejects %s before any upload',
    async (name) => {
      const valid = fixture('valid.png');
      const invalid = fixture(name);
      if (name === 'empty.svg') writeFileSync(invalid, '');
      if (name === 'oversized.pdf') truncateSync(invalid, 20 * 1024 * 1024 + 1);
      await expect(command('upload', '108', valid, invalid)).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('downloads the exact bytes through the authenticated endpoint', async () => {
    const bytes = new Uint8Array([0, 255, 10, 128]);
    fetchMock.mockResolvedValueOnce(new Response(bytes));
    const out = join(directory, 'downloaded.pdf');
    await command('download', '108', ID, '--out', out, '--org', '7', '--json');
    expect(fetchMock).toHaveBeenCalledWith(
      `https://editor.example.com/api/schemas/108/references/${ID}/file?orgId=7`,
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer test-token' }),
      }),
    );
    expect(readFileSync(out)).toEqual(Buffer.from(bytes));
    expect(JSON.parse(stdout.join(''))).toEqual({ id: ID, file: out, bytes: 4 });
  });

  it('does not overwrite an existing local file', async () => {
    const out = fixture('existing.pdf');
    fetchMock.mockResolvedValueOnce(new Response('new content'));
    await expect(command('download', '108', ID, '--out', out)).rejects.toThrow('EEXIST');
    expect(readFileSync(out, 'utf8')).toBe('sample bytes');
  });

  it('requires a download path before requesting a file', async () => {
    await expect(command('download', '108', ID)).rejects.toThrow('--out is required');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not write a download when the endpoint refuses access', async () => {
    fetchMock.mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
    const out = join(directory, 'download.pdf');
    await expect(command('download', '108', ID, '--out', out)).rejects.toThrow('403');
    expect(() => readFileSync(out)).toThrow('ENOENT');
  });

  it('confirms deletion and uses the schema-scoped authenticated endpoint', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await command('delete', '108', ID, '--yes', '--org', '7', '--json');
    expect(confirm).toHaveBeenCalledWith({
      question: expect.stringContaining(ID),
      assumeYes: true,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `https://editor.example.com/api/schemas/108/references/${ID}?orgId=7`,
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(JSON.parse(stdout.join(''))).toEqual({ id: ID, deleted: true });
  });

  it('does not delete when confirmation is declined', async () => {
    vi.mocked(confirm).mockRejectedValueOnce(new RefusedError('Aborted by user.'));
    await expect(command('delete', '108', ID)).rejects.toThrow('Aborted by user');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ assumeYes: false }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['upload', 'delete'])(
    'guards production %s before a request or prompt',
    async (action) => {
      vi.stubEnv('SEATMAP_CLI_PRODUCTION_HOSTS', 'editor.example.com');
      const argument = action === 'upload' ? fixture('plan.svg') : ID;
      await expect(command(action, '108', argument)).rejects.toThrow('Refusing');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it('permits an explicitly forced production upload', async () => {
    vi.stubEnv('SEATMAP_CLI_PRODUCTION_HOSTS', 'editor.example.com');
    fetchMock.mockResolvedValueOnce(jsonResponse(reference));
    await command('upload', '108', fixture('plan.svg'), '--force');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['0', '-1', '1.5'])('rejects an invalid schema id %s', async (id) => {
    await expect(command('list', '--', id)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a reference id containing path segments', async () => {
    await expect(command('delete', '108', '../other-schema')).rejects.toThrow('UUID');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
