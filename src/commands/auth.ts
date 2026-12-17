import { failureReason } from '../api/answer.js';
import { ApiClient } from '../api/client.js';
import { withoutSecret } from '../api/personalToken.js';
import { CliError, EXIT_FAILURE, UsageError } from '../cli/errors.js';
import { prompt } from '../cli/confirm.js';
import { stringOption } from '../cli/args.js';
import { dim, emitJson, info, isJsonMode, output, success, warn } from '../cli/output.js';
import { utcMinute } from '../cli/time.js';
import { isProductionTarget } from '../config/guards.js';
import {
  DEFAULT_PROFILE,
  deleteProfile,
  getProfile,
  listProfiles,
  normalizeBaseUrl,
  readConfig,
  saveProfile,
  writeConfig,
} from '../config/profiles.js';
import type { Profile, StoredPersonalToken } from '../config/profiles.js';
import { createContext, authenticatedContext } from './context.js';
import type { CommandContext } from './context.js';
import { TOKEN_OPTIONS, reportTokenSignIn, signInWithToken, tokenRequest } from './tokenSignIn.js';

const CREATED_TOKEN = 'The personal access token created for this sign-in';
const EARLIER_TOKEN = 'The personal access token this profile held before';

const LOGIN_OPTIONS = {
  email: { type: 'string' as const },
  password: { type: 'string' as const },
  ...TOKEN_OPTIONS,
};

function otherCurrentProfile(name: string): string | undefined {
  const config = readConfig();
  const current = config.current ?? DEFAULT_PROFILE;
  if (current === name) return undefined;
  return config.profiles[current] === undefined ? undefined : current;
}

async function signOutFailure(stored: Profile): Promise<string | undefined> {
  const client = new ApiClient({
    baseUrl: normalizeBaseUrl(stored.baseUrl),
    refreshToken: stored.refreshToken,
  });
  return client.logout().then(() => undefined, failureReason);
}

async function revokeTokenOf(holder: Profile | undefined, description: string): Promise<boolean> {
  if (holder?.personalToken === undefined) return false;
  const { id, name, expiresAt } = holder.personalToken;
  const failure = await signOutFailure(holder);
  if (failure === undefined) return true;
  warn(
    `${description}, ${id} "${name}", was not revoked: ${failure}\n` +
      `It stays valid on ${holder.baseUrl} until ${utcMinute(expiresAt)}.`,
  );
  return false;
}

function holdsTokenOf(baseUrl: string, stored: Profile | undefined): boolean {
  return stored?.personalToken !== undefined && normalizeBaseUrl(stored.baseUrl) === baseUrl;
}

export async function loginCommand(argv: readonly string[]): Promise<void> {
  const context = createContext(argv, LOGIN_OPTIONS);
  const requested = tokenRequest(context.values);

  const email =
    stringOption(context.values, 'email') ?? process.env.SEATMAP_EMAIL ?? (await prompt('Email'));

  const password =
    stringOption(context.values, 'password') ??
    process.env.SEATMAP_PASSWORD ??
    (await prompt('Password', { mask: true }));

  if (email.length === 0 || password.length === 0) {
    throw new UsageError('Email and password are required.');
  }

  const response = await context.client.login(email, password);

  const name = context.target.profileName;
  const production = isProductionTarget(context.target.baseUrl);
  const keptCurrent = production ? otherCurrentProfile(name) : undefined;
  const signedInWith = (personalToken?: StoredPersonalToken): Profile => ({
    baseUrl: context.target.baseUrl,
    token: context.client.accessToken,
    refreshToken: context.client.sessionRefreshToken,
    personalToken,
    orgId: context.target.orgId,
    user: {
      id: response.user?.id,
      email: response.user?.email,
      name: response.user?.name,
    },
  });
  const store = (profile: Profile): void => saveProfile(name, profile, keptCurrent === undefined);

  let replaced = getProfile(name);
  let signIn = await signInWithToken(context.client, name, requested);
  if (signIn.outcome === 'at-limit' && holdsTokenOf(context.target.baseUrl, replaced)) {
    store(signedInWith());
    const madeRoom = await revokeTokenOf(replaced, EARLIER_TOKEN);
    replaced = undefined;
    if (madeRoom) signIn = await signInWithToken(context.client, name, requested);
  }

  const personalToken = signIn.outcome === 'token' ? signIn.token : undefined;
  const signedIn = signedInWith(personalToken);
  try {
    store(signedIn);
  } catch (error) {
    if (signIn.outcome === 'failed') {
      warn(`Creating a personal access token failed: ${signIn.reason}`);
    }
    await revokeTokenOf(signedIn, CREATED_TOKEN);
    throw error;
  }

  success(
    `Logged in to ${context.target.baseUrl} as ${response.user?.email ?? email} (profile "${name}")`,
  );
  reportTokenSignIn(signIn, name);
  await revokeTokenOf(replaced, EARLIER_TOKEN);

  if (isJsonMode()) {
    emitJson({
      profile: name,
      baseUrl: context.target.baseUrl,
      user: response.user,
      currentProfile: keptCurrent ?? name,
      personalToken: personalToken === undefined ? null : withoutSecret(personalToken),
    });
    return;
  }

  if (production) {
    info(dim('This profile points at a production host. Mutations will require --force.'));
  }
  if (keptCurrent !== undefined) {
    info(
      dim(
        `The current profile is still "${keptCurrent}". Pass --profile ${name} to a command, or run "seatmap profiles use ${name}", to work with this one.`,
      ),
    );
  }
}

export async function logoutCommand(argv: readonly string[]): Promise<void> {
  const context = createContext(argv);
  const name = context.target.profileName;
  const stored = getProfile(name);
  if (stored === undefined) {
    info(`No stored profile named "${name}"`);
    return;
  }

  const failure = await signOutFailure(stored);
  const token = stored.personalToken;
  if (failure !== undefined && token !== undefined) {
    const problem = `The personal access token of profile "${name}" was not revoked: ${failure}`;
    const validUntil = utcMinute(token.expiresAt);
    if (!context.force) {
      throw new CliError(
        problem,
        EXIT_FAILURE,
        `The profile was kept, because it holds the only copy of the token, valid until ${validUntil}. ` +
          'Try again later, or pass --force to remove the profile and leave the token as it is.',
      );
    }
    warn(`${problem}\nToken ${token.id} "${token.name}" stays valid until ${validUntil}.`);
  }

  deleteProfile(name);
  success(
    token === undefined || failure !== undefined
      ? `Removed profile "${name}"`
      : `Revoked the personal access token and removed profile "${name}"`,
  );
}

function describeSignIn({ client, target }: CommandContext): string | undefined {
  if (target.override === 'token') return 'with the token in SEATMAP_TOKEN';
  const token = client.personalToken();
  if (token !== undefined) {
    return `until ${utcMinute(token.expiresAt)} with personal access token ${token.id} "${token.name}"`;
  }
  const expiresAt = client.sessionExpiresAt();
  return expiresAt === undefined ? undefined : `until ${utcMinute(expiresAt)}, extended by use`;
}

export async function whoamiCommand(argv: readonly string[]): Promise<void> {
  const context = authenticatedContext(argv);
  const response = await context.client.currentUser();

  if (!response.success) {
    throw new UsageError('Session is not valid.', 'Run "seatmap login" again.');
  }

  if (isJsonMode()) {
    const expiresAt = context.client.sessionExpiresAt();
    emitJson({
      profile: context.target.profileName,
      baseUrl: context.target.baseUrl,
      production: isProductionTarget(context.target.baseUrl),
      user: response.user,
      sessionExpiresAt: expiresAt === undefined ? null : new Date(expiresAt).toISOString(),
      personalToken: context.client.personalToken() ?? null,
    });
    return;
  }

  info(`Profile     ${context.target.profileName}`);
  info(`Endpoint    ${context.target.baseUrl}`);
  info(`Production  ${isProductionTarget(context.target.baseUrl) ? 'yes' : 'no'}`);
  info(`User        ${response.user?.email ?? 'unknown'}`);
  if (context.target.orgId !== undefined) info(`Org         ${context.target.orgId}`);
  const signIn = describeSignIn(context);
  if (signIn !== undefined) info(`Signed in   ${signIn}`);
}

export async function profilesCommand(argv: readonly string[]): Promise<void> {
  const context = createContext(argv);
  const sub = context.positionals[0];

  if (sub === 'use') {
    const name = context.positionals[1];
    if (!name) throw new UsageError('Usage: seatmap profiles use <name>');
    const config = readConfig();
    if (!config.profiles[name]) {
      throw new UsageError(`No profile named "${name}"`, 'Run "seatmap profiles" to list them.');
    }
    config.current = name;
    writeConfig(config);
    success(`Switched to profile "${name}"`);
    return;
  }

  if (sub !== undefined && sub !== 'list') {
    throw new UsageError(
      `Unknown subcommand "${sub}"`,
      'Usage: seatmap profiles [list|use <name>]',
    );
  }

  const profiles = listProfiles().map((entry) => ({
    name: entry.name,
    current: entry.current,
    baseUrl: entry.profile.baseUrl,
    user: entry.profile.user?.email ?? '',
    production: isProductionTarget(entry.profile.baseUrl),
  }));

  output(profiles, [
    { header: '', value: (row) => (row.current ? '*' : ' ') },
    { header: 'NAME', value: (row) => row.name },
    { header: 'ENDPOINT', value: (row) => row.baseUrl },
    { header: 'USER', value: (row) => row.user },
    { header: 'PROD', value: (row) => (row.production ? 'yes' : 'no') },
  ]);
}
