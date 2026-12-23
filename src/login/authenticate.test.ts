import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../api/client.js';
import { prompt } from '../cli/confirm.js';
import { RefusedError } from '../cli/errors.js';
import { authenticate } from './authenticate.js';
import { signInThroughBrowser } from './browserSignIn.js';

vi.mock('../cli/confirm.js', () => ({ prompt: vi.fn() }));
vi.mock('./browserSignIn.js', () => ({ signInThroughBrowser: vi.fn() }));

const EDITOR = 'https://editor.example.com';
const BROWSER_SESSION = { success: true, token: 'from-browser' };
const PASSWORD_SESSION = { success: true, token: 'from-password' };
const realIsTTY = process.stdin.isTTY;

const client = new ApiClient({ baseUrl: EDITOR });
const offers = vi.spyOn(client, 'offersBrowserSignIn');
const login = vi.spyOn(client, 'login');
let shown: string;

function atTerminal(isTTY: boolean): void {
  Object.defineProperty(process.stdin, 'isTTY', { value: isTTY, configurable: true });
}

beforeEach(() => {
  atTerminal(true);
  for (const name of ['SEATMAP_EMAIL', 'SEATMAP_PASSWORD', 'CI']) vi.stubEnv(name, undefined);
  offers.mockResolvedValue(true);
  login.mockResolvedValue(PASSWORD_SESSION);
  vi.mocked(signInThroughBrowser).mockResolvedValue(BROWSER_SESSION);
  vi.mocked(prompt).mockImplementation(async (question) => `typed ${question}`);
  shown = '';
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    shown += String(chunk);
    return true;
  });
});

afterEach(() => {
  Object.defineProperty(process.stdin, 'isTTY', { value: realIsTTY, configurable: true });
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.mocked(process.stderr.write).mockRestore();
});

describe('authenticate', () => {
  it('signs in through the browser and asks for nothing', async () => {
    await expect(authenticate(client, {})).resolves.toBe(BROWSER_SESSION);

    expect(signInThroughBrowser).toHaveBeenCalledWith(client, { open: true });
    expect(prompt).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });

  it('opens no browser with --no-browser', async () => {
    await authenticate(client, { 'no-browser': true });

    expect(signInThroughBrowser).toHaveBeenCalledWith(client, { open: false });
  });

  it('asks for the password where the instance offers nothing else', async () => {
    offers.mockResolvedValue(false);

    await expect(authenticate(client, {})).resolves.toBe(PASSWORD_SESSION);

    expect(shown).toContain(`${EDITOR} does not offer a sign-in through the browser.`);
    expect(prompt).toHaveBeenCalledWith('Password', { mask: true });
    expect(login).toHaveBeenCalledWith('typed Email', 'typed Password');
    expect(signInThroughBrowser).not.toHaveBeenCalled();
  });

  it.each([
    ['--email', { email: 'user@example.com' }, 'user@example.com', 'typed Password'],
    ['--password', { password: 'secret' }, 'typed Email', 'secret'],
  ])('uses the password when %s is given', async (_, values, email, password) => {
    await expect(authenticate(client, values)).resolves.toBe(PASSWORD_SESSION);

    expect(login).toHaveBeenCalledWith(email, password);
    expect(offers).not.toHaveBeenCalled();
  });

  it('uses the account from the environment without a question', async () => {
    vi.stubEnv('SEATMAP_EMAIL', 'user@example.com');
    vi.stubEnv('SEATMAP_PASSWORD', 'secret');
    atTerminal(false);

    await expect(authenticate(client, {})).resolves.toBe(PASSWORD_SESSION);

    expect(login).toHaveBeenCalledWith('user@example.com', 'secret');
    expect(prompt).not.toHaveBeenCalled();
    expect(offers).not.toHaveBeenCalled();
  });

  it.each([
    ['', ''],
    ['user@example.com', ''],
    ['', 'secret'],
  ])('takes the variables "%s" and "%s" for a mistake, not for a wish', async (email, password) => {
    vi.stubEnv('SEATMAP_EMAIL', email);
    vi.stubEnv('SEATMAP_PASSWORD', password);

    await expect(authenticate(client, {})).rejects.toThrow('Email and password are required.');
    expect(login).not.toHaveBeenCalled();
    expect(signInThroughBrowser).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'false', 'False', '0'])(
    'waits for a browser without a terminal when CI is %j',
    async (ci) => {
      atTerminal(false);
      vi.stubEnv('CI', ci);

      await expect(authenticate(client, {})).resolves.toBe(BROWSER_SESSION);
    },
  );

  it('sends the user to a terminal when it can neither open a browser nor ask', async () => {
    atTerminal(false);
    offers.mockResolvedValue(false);

    await expect(authenticate(client, {})).rejects.toThrow(
      new RefusedError(
        `${EDITOR} does not offer a sign-in through the browser.`,
        'Run the command in a terminal. A script can pass --email and --password, or set SEATMAP_EMAIL and SEATMAP_PASSWORD.',
      ),
    );
    expect(prompt).not.toHaveBeenCalled();
  });

  it('uses the browser at a terminal that sets CI', async () => {
    vi.stubEnv('CI', 'true');

    await expect(authenticate(client, {})).resolves.toBe(BROWSER_SESSION);
  });

  it.each(['true', '1'])('does not wait for a browser in a job with CI=%s', async (ci) => {
    atTerminal(false);
    vi.stubEnv('CI', ci);
    vi.mocked(prompt).mockRejectedValueOnce(new Error('no terminal'));

    await expect(authenticate(client, {})).rejects.toThrow('no terminal');

    expect(offers).not.toHaveBeenCalled();
    expect(signInThroughBrowser).not.toHaveBeenCalled();
  });
});
