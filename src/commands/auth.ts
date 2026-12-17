import { ApiClient } from '../api/client.js';
import { UsageError } from '../cli/errors.js';
import { prompt } from '../cli/confirm.js';
import { stringOption } from '../cli/args.js';
import { dim, emitJson, info, isJsonMode, output, success } from '../cli/output.js';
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
import { createContext, authenticatedContext } from './context.js';

const LOGIN_OPTIONS = {
  email: { type: 'string' as const },
  password: { type: 'string' as const },
};

function otherCurrentProfile(name: string): string | undefined {
  const config = readConfig();
  const current = config.current ?? DEFAULT_PROFILE;
  if (current === name) return undefined;
  return config.profiles[current] === undefined ? undefined : current;
}

export async function loginCommand(argv: readonly string[]): Promise<void> {
  const context = createContext(argv, LOGIN_OPTIONS);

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

  saveProfile(
    name,
    {
      baseUrl: context.target.baseUrl,
      token: response.token,
      refreshToken: response.refreshToken,
      orgId: context.target.orgId,
      user: {
        id: response.user?.id,
        email: response.user?.email,
        name: response.user?.name,
      },
    },
    keptCurrent === undefined,
  );

  if (isJsonMode()) {
    emitJson({
      profile: name,
      baseUrl: context.target.baseUrl,
      user: response.user,
      currentProfile: keptCurrent ?? name,
    });
    return;
  }

  success(
    `Logged in to ${context.target.baseUrl} as ${response.user?.email ?? email} (profile "${name}")`,
  );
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
  const name = createContext(argv).target.profileName;
  const stored = getProfile(name);
  if (stored === undefined) {
    info(`No stored profile named "${name}"`);
    return;
  }

  await new ApiClient({
    baseUrl: normalizeBaseUrl(stored.baseUrl),
    refreshToken: stored.refreshToken,
  }).logout();
  deleteProfile(name);
  success(`Removed profile "${name}"`);
}

export async function whoamiCommand(argv: readonly string[]): Promise<void> {
  const context = authenticatedContext(argv);
  const response = await context.client.currentUser();

  if (!response.success) {
    throw new UsageError('Session is not valid.', 'Run "seatmap login" again.');
  }

  if (isJsonMode()) {
    emitJson({
      profile: context.target.profileName,
      baseUrl: context.target.baseUrl,
      production: isProductionTarget(context.target.baseUrl),
      user: response.user,
    });
    return;
  }

  info(`Profile     ${context.target.profileName}`);
  info(`Endpoint    ${context.target.baseUrl}`);
  info(`Production  ${isProductionTarget(context.target.baseUrl) ? 'yes' : 'no'}`);
  info(`User        ${response.user?.email ?? 'unknown'}`);
  if (context.target.orgId !== undefined) info(`Org         ${context.target.orgId}`);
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
