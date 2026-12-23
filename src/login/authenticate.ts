import { stdin } from 'node:process';
import type { ApiClient } from '../api/client.js';
import type { LoginResponse } from '../api/types.js';
import { boolOption, stringOption } from '../cli/args.js';
import type { OptionValues } from '../cli/args.js';
import { prompt } from '../cli/confirm.js';
import { RefusedError, UsageError } from '../cli/errors.js';
import { dim, notice } from '../cli/output.js';
import { environmentValue } from '../config/profiles.js';
import { SCRIPTED_SIGN_IN } from '../config/signIn.js';
import { signInThroughBrowser } from './browserSignIn.js';

export const SIGN_IN_OPTIONS = {
  email: { type: 'string' as const },
  password: { type: 'string' as const },
  'no-browser': { type: 'boolean' as const },
};

const NOT_IN_CI = ['0', 'false'];

function runsInCi(): boolean {
  const ci = environmentValue('CI');
  return ci !== undefined && !NOT_IN_CI.includes(ci.toLowerCase());
}

function isAttended(): boolean {
  return stdin.isTTY === true || !runsInCi();
}

async function signInWithPassword(
  client: ApiClient,
  givenEmail: string | undefined,
  givenPassword: string | undefined,
): Promise<LoginResponse> {
  const email = givenEmail ?? (await prompt('Email'));
  const password = givenPassword ?? (await prompt('Password', { mask: true }));
  if (email.length === 0 || password.length === 0) {
    throw new UsageError('Email and password are required.');
  }
  return client.login(email, password);
}

export async function authenticate(
  client: ApiClient,
  values: OptionValues,
): Promise<LoginResponse> {
  const email = stringOption(values, 'email') ?? process.env.SEATMAP_EMAIL;
  const password = stringOption(values, 'password') ?? process.env.SEATMAP_PASSWORD;

  if (email === undefined && password === undefined && isAttended()) {
    if (await client.offersBrowserSignIn()) {
      return signInThroughBrowser(client, { open: !boolOption(values, 'no-browser') });
    }
    const reason = `${client.baseUrl} does not offer a sign-in through the browser.`;
    if (!stdin.isTTY) {
      throw new RefusedError(reason, `Run the command in a terminal. ${SCRIPTED_SIGN_IN}`);
    }
    notice(dim(reason));
  }
  return signInWithPassword(client, email, password);
}
