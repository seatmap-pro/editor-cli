import { stdin } from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { SIGN_IN_PAGE } from '../api/browserSignIn.js';
import type { ApiClient } from '../api/client.js';
import type { LoginResponse } from '../api/types.js';
import { AuthError, CliError, EXIT_FAILURE, RefusedError, describeError } from '../cli/errors.js';
import { notice } from '../cli/output.js';
import { SCRIPTED_SIGN_IN } from '../config/signIn.js';
import { askForCode } from './askForCode.js';
import { startCallbackServer } from './callbackServer.js';
import type { CallbackServer } from './callbackServer.js';
import { openBrowser } from './openBrowser.js';
import { createSignInSecrets } from './secrets.js';
import type { SignInSecrets } from './secrets.js';

const PATIENCE_MS = 10 * 60_000;
const PASTE_IN_TERMINAL =
  'Run the command in a terminal, where the code from the browser can be pasted';

export type SignInClient = Pick<ApiClient, 'baseUrl' | 'completeBrowserSignIn'>;

export interface BrowserSignInOptions {
  open: boolean;
  patienceMs?: number;
}

function signInLink(client: SignInClient, secrets: SignInSecrets, port?: number): string {
  const parameters = new URLSearchParams({ challenge: secrets.codeChallenge });
  if (port !== undefined) {
    parameters.set('port', String(port));
    parameters.set('state', secrets.state);
  }
  return `${client.baseUrl}${SIGN_IN_PAGE}?${parameters.toString()}`;
}

async function callbackServerFor(
  secrets: SignInSecrets,
  canPaste: boolean,
): Promise<CallbackServer | undefined> {
  try {
    return await startCallbackServer(secrets.state);
  } catch (error) {
    if (canPaste) return undefined;
    throw new CliError(
      `Cannot wait for the browser on 127.0.0.1: ${describeError(error)}`,
      EXIT_FAILURE,
      `${PASTE_IN_TERMINAL}.`,
    );
  }
}

function instructions(baseUrl: string, link: string, opening: boolean, canPaste: boolean): string {
  const when = opening
    ? `Opening your browser to sign in to ${baseUrl}.\nIf it does not open`
    : `To sign in to ${baseUrl}`;
  const what = canPaste
    ? 'open this link in any browser and paste the code it shows'
    : 'open this link in a browser on this computer';
  return `${when}, ${what}:\n\n  ${link}\n`;
}

async function signInFromCallback(
  client: SignInClient,
  server: CallbackServer,
  codeVerifier: string,
): Promise<LoginResponse> {
  const { code, answer } = await server.received;
  if (code === undefined) {
    await answer('cancelled');
    throw new RefusedError('The sign-in was cancelled in the browser.');
  }
  try {
    const response = await client.completeBrowserSignIn(code, codeVerifier);
    await answer('signed-in');
    return response;
  } catch (error) {
    await answer('failed');
    throw error;
  }
}

async function signInFromPastedCode(
  client: SignInClient,
  codeVerifier: string,
  signal: AbortSignal,
): Promise<LoginResponse> {
  for (;;) {
    const code = await askForCode(signal);
    if (code.length === 0) continue;
    try {
      return await client.completeBrowserSignIn(code, codeVerifier);
    } catch (error) {
      if (!(error instanceof AuthError) || signal.aborted) throw error;
      notice(`${error.message} Paste it again, or reload the browser page for a new one.`);
    }
  }
}

async function giveUp(patienceMs: number, signal: AbortSignal): Promise<never> {
  await delay(patienceMs, undefined, { signal });
  throw new AuthError(
    'The sign-in was not allowed in time.',
    'Run the command again for a new link.',
  );
}

export async function signInThroughBrowser(
  client: SignInClient,
  { open, patienceMs = PATIENCE_MS }: BrowserSignInOptions,
): Promise<LoginResponse> {
  const canPaste = stdin.isTTY === true;
  const secrets = createSignInSecrets();
  const server = await callbackServerFor(secrets, canPaste);
  const returningLink = signInLink(client, secrets, server?.port);
  const shownLink = canPaste ? signInLink(client, secrets) : returningLink;
  const over = new AbortController();

  try {
    const opening = open && openBrowser(returningLink);
    if (open && !opening && !canPaste) {
      throw new RefusedError(
        'No browser can be opened here, and there is no terminal to paste a code into.',
        `${PASTE_IN_TERMINAL}. ${SCRIPTED_SIGN_IN}`,
      );
    }
    notice(instructions(client.baseUrl, shownLink, opening, canPaste));

    const attempts: Promise<LoginResponse>[] = [giveUp(patienceMs, over.signal)];
    if (server) attempts.push(signInFromCallback(client, server, secrets.codeVerifier));
    if (canPaste) attempts.push(signInFromPastedCode(client, secrets.codeVerifier, over.signal));
    return await Promise.race(attempts);
  } finally {
    over.abort();
    server?.close();
    if (canPaste) notice('');
  }
}
