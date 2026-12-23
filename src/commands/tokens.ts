import type { ApiClient } from '../api/client.js';
import type { PersonalTokenDTO } from '../api/types.js';
import { positionalNumber } from '../cli/args.js';
import { confirm } from '../cli/confirm.js';
import { ApiError, CliError, UsageError } from '../cli/errors.js';
import { dim, emitJson, info, isJsonMode, output, quoted, success } from '../cli/output.js';
import { utcMinute } from '../cli/time.js';
import { assertMutationAllowed } from '../config/guards.js';
import { listTokensCommand, signInCommand } from '../config/signIn.js';
import { authenticatedContext } from './context.js';
import type { CommandContext } from './context.js';

async function activeTokens(client: ApiClient): Promise<PersonalTokenDTO[]> {
  try {
    return await client.activePersonalTokens();
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      throw new CliError(`${client.baseUrl} does not offer personal access tokens.`);
    }
    throw error;
  }
}

async function listTokens({ client }: CommandContext): Promise<void> {
  const held = client.personalToken()?.id;
  const rows = (await activeTokens(client)).map((token) => ({
    id: token.id,
    name: token.name,
    createdAt: token.createdAt,
    expiresAt: token.expiresAt,
    lastUsedAt: token.lastUsedAt ?? null,
    heldByProfile: token.id === held,
  }));

  output(rows, [
    { header: '', value: (row) => (row.heldByProfile ? '*' : ' ') },
    { header: 'ID', value: (row) => String(row.id) },
    { header: 'NAME', value: (row) => row.name },
    { header: 'CREATED', value: (row) => utcMinute(row.createdAt) },
    { header: 'EXPIRES', value: (row) => utcMinute(row.expiresAt) },
    {
      header: 'LAST USED',
      value: (row) => (row.lastUsedAt === null ? 'never' : utcMinute(row.lastUsedAt)),
    },
  ]);
}

function requestedIds(positionals: readonly string[]): number[] {
  const ids = positionals.slice(1).map((_, at) => positionalNumber(positionals, at + 1, 'tokenId'));
  if (ids.length === 0) {
    throw new UsageError(
      'At least one <tokenId> is required',
      'Run "seatmap tokens" to list the active ones.',
    );
  }
  return [...new Set(ids)];
}

async function revokeToken(client: ApiClient, { id, name }: PersonalTokenDTO): Promise<void> {
  try {
    await client.revokePersonalToken(id);
  } catch (error) {
    const unknown = error instanceof ApiError && error.status === 404;
    if (!unknown || (await activeTokens(client)).some((token) => token.id === id)) throw error;
    success(`Personal access token ${id} "${name}" had already ended`);
    return;
  }
  success(`Revoked personal access token ${id} "${name}"`);
}

async function revokeTokens(context: CommandContext): Promise<void> {
  const { client, target } = context;
  const ids = requestedIds(context.positionals);
  assertMutationAllowed({
    baseUrl: target.baseUrl,
    action: `revoke ${ids.length} personal access token(s)`,
    force: context.force,
  });

  const held = client.personalToken()?.id;
  const active = await activeTokens(client);
  const chosen = ids
    .map((id) => {
      const token = active.find((candidate) => candidate.id === id);
      if (token !== undefined) return token;
      throw new CliError(
        `This account has no active personal access token ${id}.`,
        undefined,
        `List the active ones with: ${listTokensCommand(target.profileName)}`,
      );
    })
    .sort((first, second) => Number(first.id === held) - Number(second.id === held));

  const listing = chosen.map((token) => `  ${token.id} ${quoted(token.name)}`).join('\n');
  await confirm({
    question: `Revoke these personal access tokens on ${target.baseUrl}? Whatever signs in with them is signed out.\n${listing}`,
    assumeYes: context.yes,
  });

  const revoked = new Set<number>();
  try {
    for (const token of chosen) {
      await revokeToken(client, token);
      revoked.add(token.id);
    }
  } finally {
    if (isJsonMode()) emitJson(chosen.map(({ id }) => ({ id, revoked: revoked.has(id) })));
  }

  if (chosen.some((token) => token.id === held)) {
    info(
      dim(
        `Profile "${target.profileName}" was signed in with it. Sign in again with: ` +
          signInCommand(target.profileName, target.baseUrl),
      ),
    );
  }
}

export async function tokensCommand(argv: readonly string[]): Promise<void> {
  const context = authenticatedContext(argv);
  const sub = context.positionals[0] ?? 'list';
  switch (sub) {
    case 'list':
      return listTokens(context);
    case 'revoke':
      return revokeTokens(context);
    default:
      throw new UsageError(
        `Unknown subcommand "seatmap tokens ${sub}"`,
        'Available: list, revoke <tokenId...>',
      );
  }
}
