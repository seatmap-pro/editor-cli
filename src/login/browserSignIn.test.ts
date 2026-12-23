import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthError, CliError, RefusedError } from '../cli/errors.js';
import { askForCode } from './askForCode.js';
import { signInThroughBrowser } from './browserSignIn.js';
import * as callbacks from './callbackServer.js';
import { openBrowser } from './openBrowser.js';
import { challengeOf } from './secrets.js';

vi.mock('./openBrowser.js', () => ({ openBrowser: vi.fn(() => true) }));
vi.mock('./askForCode.js', () => ({ askForCode: vi.fn() }));
vi.mock('./callbackServer.js', { spy: true });

const EDITOR = 'https://editor.example.com';
const SESSION = { success: true, token: 'access', refreshToken: 'refresh' };
const REFUSED = new AuthError('The sign-in code is not valid or has expired.');
const realIsTTY = process.stdin.isTTY;

const completeBrowserSignIn = vi.fn();
const client = { baseUrl: EDITOR, completeBrowserSignIn };
let shown: string;

function atTerminal(isTTY: boolean): void {
  Object.defineProperty(process.stdin, 'isTTY', { value: isTTY, configurable: true });
}

function untilOver(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('over')), { once: true });
  });
}

async function openedLink(): Promise<URL> {
  await vi.waitFor(() => expect(openBrowser).toHaveBeenCalled());
  return new URL(vi.mocked(openBrowser).mock.calls[0]?.[0] ?? '');
}

async function comeBack(answer: Record<string, string>): Promise<string> {
  const link = (await openedLink()).searchParams;
  const query = new URLSearchParams({ ...answer, state: link.get('state') ?? '' });
  const response = await fetch(`http://127.0.0.1:${link.get('port')}/callback?${query}`);
  return response.text();
}

function shownLinks(): URL[] {
  return (shown.match(/https:\S+\?\S+/g) ?? []).map((link) => new URL(link));
}

beforeEach(() => {
  atTerminal(false);
  shown = '';
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    shown += String(chunk);
    return true;
  });
  completeBrowserSignIn.mockResolvedValue(SESSION);
  vi.mocked(openBrowser).mockReturnValue(true);
  vi.mocked(askForCode).mockImplementation(untilOver);
});

afterEach(() => {
  Object.defineProperty(process.stdin, 'isTTY', { value: realIsTTY, configurable: true });
  vi.clearAllMocks();
  vi.mocked(process.stderr.write).mockRestore();
});

describe('signInThroughBrowser', () => {
  it('opens the sign-in page and takes the code it returns with', async () => {
    const signingIn = signInThroughBrowser(client, { open: true });
    const link = await openedLink();
    expect(`${link.origin}${link.pathname}`).toBe(`${EDITOR}/app/cli/sign-in`);
    expect([...link.searchParams.keys()].sort()).toEqual(['challenge', 'port', 'state']);

    const page = await comeBack({ code: 'one-time' });

    await expect(signingIn).resolves.toBe(SESSION);
    expect(page).toContain('Signed in');
    const [code, verifier] = completeBrowserSignIn.mock.calls[0] ?? [];
    expect(code).toBe('one-time');
    expect(challengeOf(String(verifier))).toBe(link.searchParams.get('challenge'));
    expect(link.href).not.toContain(String(verifier));
    expect(shown).not.toContain(String(verifier));
  });

  it('ends when the person cancels in the browser', async () => {
    const signingIn = signInThroughBrowser(client, { open: true });
    const ended = expect(signingIn).rejects.toThrow(
      new RefusedError('The sign-in was cancelled in the browser.'),
    );

    expect(await comeBack({ error: 'access_denied' })).toContain('Sign-in cancelled');

    await ended;
    expect(completeBrowserSignIn).not.toHaveBeenCalled();
  });

  it('says in the browser too that the sign-in failed', async () => {
    completeBrowserSignIn.mockRejectedValue(REFUSED);
    const signingIn = signInThroughBrowser(client, { open: true });
    const ended = expect(signingIn).rejects.toBe(REFUSED);

    expect(await comeBack({ code: 'expired' })).toContain('Sign-in failed');

    await ended;
  });

  it('gives up when nobody answers', async () => {
    await expect(signInThroughBrowser(client, { open: true, patienceMs: 20 })).rejects.toThrow(
      'The sign-in was not allowed in time.',
    );

    await expect(comeBack({ code: 'late' })).rejects.toThrow();
  });

  it('shows the returning link where nothing can be pasted', async () => {
    const signingIn = signInThroughBrowser(client, { open: true });
    await comeBack({ code: 'one-time' });
    await signingIn;

    expect(shown).toContain(`Opening your browser to sign in to ${EDITOR}.`);
    expect(shown).toContain('open this link in a browser on this computer:');
    expect(shownLinks().map(String)).toEqual([String(await openedLink())]);
    expect(askForCode).not.toHaveBeenCalled();
  });

  it('only shows the link when it may not open a browser', async () => {
    const signingIn = signInThroughBrowser(client, { open: false });
    await vi.waitFor(() => expect(shownLinks()).toHaveLength(1));
    const link = shownLinks()[0]?.searchParams;
    const query = new URLSearchParams({ code: 'one-time', state: link?.get('state') ?? '' });
    await fetch(`http://127.0.0.1:${link?.get('port')}/callback?${query}`);

    await expect(signingIn).resolves.toBe(SESSION);
    expect(openBrowser).not.toHaveBeenCalled();
    expect(shown).toContain(`To sign in to ${EDITOR}, open this link`);
    expect(shown).not.toContain('Opening your browser');
  });

  it('does not wait where it can neither open a browser nor take a code', async () => {
    vi.mocked(openBrowser).mockReturnValue(false);

    await expect(signInThroughBrowser(client, { open: true })).rejects.toThrow(
      new RefusedError(
        'No browser can be opened here, and there is no terminal to paste a code into.',
        'Run the command in a terminal, where the code from the browser can be pasted. A script can pass --email and --password, or set SEATMAP_EMAIL and SEATMAP_PASSWORD.',
      ),
    );

    expect(shown).toBe('');
    await expect(comeBack({ code: 'late' })).rejects.toThrow();
  });

  it('needs a terminal when it cannot listen for the browser', async () => {
    vi.mocked(callbacks.startCallbackServer).mockRejectedValueOnce(new Error('listen EPERM'));

    await expect(signInThroughBrowser(client, { open: true })).rejects.toThrow(
      'Cannot wait for the browser on 127.0.0.1: listen EPERM',
    );
    expect(openBrowser).not.toHaveBeenCalled();
  });
});

describe('signInThroughBrowser at a terminal', () => {
  beforeEach(() => atTerminal(true));

  it('takes a pasted code and shows a link that leads to one', async () => {
    vi.mocked(askForCode).mockResolvedValueOnce('pasted');

    await expect(signInThroughBrowser(client, { open: true })).resolves.toBe(SESSION);

    const [code, verifier] = completeBrowserSignIn.mock.calls[0] ?? [];
    expect(code).toBe('pasted');
    expect(shown).toContain('open this link in any browser and paste the code it shows:');
    expect(shownLinks().map((link) => [...link.searchParams])).toEqual([
      [['challenge', challengeOf(String(verifier))]],
    ]);
  });

  it('takes a pasted code where no browser can be opened', async () => {
    vi.mocked(openBrowser).mockReturnValue(false);
    vi.mocked(askForCode).mockResolvedValueOnce('pasted');

    await expect(signInThroughBrowser(client, { open: true })).resolves.toBe(SESSION);

    expect(shown).toContain(`To sign in to ${EDITOR}, open this link in any browser`);
  });

  it('says nothing about a pasted code once the browser has returned', async () => {
    let refuse: (reason: Error) => void = () => undefined;
    completeBrowserSignIn.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    vi.mocked(askForCode).mockResolvedValueOnce('mistyped');
    const signingIn = signInThroughBrowser(client, { open: true });
    await vi.waitFor(() => expect(completeBrowserSignIn).toHaveBeenCalled());

    await comeBack({ code: 'one-time' });
    await expect(signingIn).resolves.toBe(SESSION);
    const shownBefore = shown;
    refuse(REFUSED);
    await new Promise((resolve) => setImmediate(resolve));

    expect(shown).toBe(shownBefore);
    expect(askForCode).toHaveBeenCalledTimes(1);
  });

  it('still takes the code the browser returns with', async () => {
    const signingIn = signInThroughBrowser(client, { open: true });

    await comeBack({ code: 'one-time' });

    await expect(signingIn).resolves.toBe(SESSION);
    expect(vi.mocked(askForCode).mock.calls[0]?.[0].aborted).toBe(true);
    expect(shown.endsWith('\n')).toBe(true);
  });

  it('asks again after an empty line and after a code that does not work', async () => {
    vi.mocked(askForCode)
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce('mistyped')
      .mockResolvedValueOnce('pasted');
    completeBrowserSignIn.mockRejectedValueOnce(REFUSED);

    await expect(signInThroughBrowser(client, { open: true })).resolves.toBe(SESSION);

    expect(completeBrowserSignIn.mock.calls.map(([code]) => code)).toEqual(['mistyped', 'pasted']);
    expect(shown).toContain(`${REFUSED.message} Paste it again, or reload the browser page`);
  });

  it('does not ask again when the instance cannot be reached', async () => {
    vi.mocked(askForCode).mockResolvedValueOnce('pasted');
    const unreachable = new CliError(`Cannot reach ${EDITOR}`);
    completeBrowserSignIn.mockRejectedValueOnce(unreachable);

    await expect(signInThroughBrowser(client, { open: true })).rejects.toBe(unreachable);
    expect(askForCode).toHaveBeenCalledTimes(1);
  });

  it('ends when the person leaves the prompt', async () => {
    const left = new RefusedError('Aborted by user.');
    vi.mocked(askForCode).mockRejectedValueOnce(left);

    await expect(signInThroughBrowser(client, { open: true })).rejects.toBe(left);
    await expect(comeBack({ code: 'late' })).rejects.toThrow();
  });

  it('works by pasting alone when it cannot listen for the browser', async () => {
    vi.mocked(callbacks.startCallbackServer).mockRejectedValueOnce(new Error('listen EPERM'));
    vi.mocked(askForCode).mockResolvedValueOnce('pasted');

    await expect(signInThroughBrowser(client, { open: true })).resolves.toBe(SESSION);

    expect([...(await openedLink()).searchParams.keys()]).toEqual(['challenge']);
  });
});
