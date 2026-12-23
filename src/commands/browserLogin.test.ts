import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigFile, Profile } from '../config/profiles.js';
import { openBrowser } from '../login/openBrowser.js';
import { challengeOf } from '../login/secrets.js';
import { loginCommand } from './auth.js';

vi.mock('../login/openBrowser.js', () => ({ openBrowser: vi.fn() }));

const realIsTTY = process.stdin.isTTY;
const ISSUED = {
  id: 31,
  name: 'seatmap CLI on workshop (local)',
  token: 'personal-secret',
  expiresAt: '2100-01-01T00:00:00Z',
};

let dir: string;
let editor: Server;
let editorUrl: string;
let approvedChallenge: string | null;
let servesPages: boolean;
let issuesTokens: boolean;
let received: string[];
let stdout: string;
let stderr: string;

function startEditor(): Promise<void> {
  editor = createServer((request, response) => {
    const answer = (status: number, body: object): void => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    received.push(`${request.url} ${request.headers.authorization ?? 'without a session'}`);
    if (request.url === '/api/auth/cli') return answer(200, { browser: true });
    if (request.url === '/app/cli/sign-in') return answer(servesPages ? 200 : 404, {});
    if (issuesTokens && request.url === '/api/auth/tokens') return answer(200, ISSUED);
    if (issuesTokens && request.url === '/api/auth/refresh') {
      return answer(200, { success: true, token: 'token-access' });
    }
    if (request.url !== '/api/auth/cli/session') return answer(404, {});
    void text(request).then((body) => {
      const { code, codeVerifier } = JSON.parse(body) as Record<string, string>;
      const matches = code === 'one-time' && challengeOf(codeVerifier ?? '') === approvedChallenge;
      if (!matches) return answer(403, { success: false });
      const user = { id: 1, email: 'user@example.com' };
      answer(200, { success: true, token: 'access', refreshToken: 'refresh', user });
    });
  });
  return new Promise((resolve) => {
    editor.listen(0, '127.0.0.1', () => {
      editorUrl = `http://127.0.0.1:${(editor.address() as AddressInfo).port}`;
      resolve();
    });
  });
}

function browserThat(answers: (link: URLSearchParams) => Record<string, string>): void {
  vi.mocked(openBrowser).mockImplementation((url) => {
    const link = new URL(url).searchParams;
    const query = new URLSearchParams({ ...answers(link), state: link.get('state') ?? '' });
    fetch(`http://127.0.0.1:${link.get('port')}/callback?${query}`).catch(() => undefined);
    return true;
  });
}

function personWhoAllows(): void {
  browserThat((link) => {
    approvedChallenge = link.get('challenge');
    return { code: 'one-time' };
  });
}

function storedProfile(): Profile | undefined {
  const config = JSON.parse(readFileSync(join(dir, 'cli.json'), 'utf8')) as ConfigFile;
  return config.profiles['local'];
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-browser-login-'));
  vi.stubEnv('SEATMAP_CLI_CONFIG', join(dir, 'cli.json'));
  for (const name of [
    'SEATMAP_API_URL',
    'SEATMAP_EMAIL',
    'SEATMAP_PASSWORD',
    'SEATMAP_PROFILE',
    'SEATMAP_TOKEN',
    'CI',
  ]) {
    vi.stubEnv(name, undefined);
  }
  Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
  servesPages = true;
  issuesTokens = false;
  received = [];
  stdout = '';
  stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  await startEditor();
});

afterEach(() => {
  Object.defineProperty(process.stdin, 'isTTY', { value: realIsTTY, configurable: true });
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  editor.close();
  editor.closeAllConnections();
  rmSync(dir, { recursive: true, force: true });
});

describe('seatmap login through the browser', () => {
  it('stores the session the person allowed', async () => {
    personWhoAllows();

    await loginCommand(['--profile', 'local', '--url', editorUrl, '--json']);

    expect(storedProfile()).toMatchObject({
      baseUrl: editorUrl,
      token: 'access',
      refreshToken: 'refresh',
      user: { id: 1, email: 'user@example.com' },
    });
    expect(JSON.parse(stdout)).toMatchObject({
      profile: 'local',
      user: { email: 'user@example.com' },
    });
    expect(stderr).toContain(`Opening your browser to sign in to ${editorUrl}.`);
  });

  it('trades that session for a personal access token where the editor issues them', async () => {
    issuesTokens = true;
    personWhoAllows();

    await loginCommand(['--profile', 'local', '--url', editorUrl]);

    expect(received).toContain('/api/auth/tokens Bearer access');
    expect(storedProfile()).toMatchObject({
      token: 'token-access',
      refreshToken: 'personal-secret',
      personalToken: { id: 31, secret: 'personal-secret' },
      user: { email: 'user@example.com' },
    });
  });

  it('refuses wrong options before it opens the browser', async () => {
    await expect(
      loginCommand(['--profile', 'local', '--url', editorUrl, '--token-days', '0']),
    ).rejects.toThrow('--token-days expects a whole number of days, 1 or more.');
    expect(openBrowser).not.toHaveBeenCalled();
    expect(received).toEqual([]);
  });

  it('does not open the browser at an address that serves the API alone', async () => {
    servesPages = false;

    await expect(loginCommand(['--profile', 'local', '--url', editorUrl])).rejects.toThrow(
      `${editorUrl} does not offer a sign-in through the browser.`,
    );
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it('stores nothing after a refused code', async () => {
    browserThat(() => {
      approvedChallenge = 'of another command';
      return { code: 'one-time' };
    });

    await expect(loginCommand(['--profile', 'local', '--url', editorUrl])).rejects.toThrow(
      'The sign-in code is not valid or has expired.',
    );
    expect(() => readFileSync(join(dir, 'cli.json'))).toThrow();
  });
});
