import { statSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { boolOption, numberOption, parseCommandArgs, stringOption } from '../cli/args.js';
import type { OptionValues } from '../cli/args.js';
import { UsageError } from '../cli/errors.js';
import { configureOutput } from '../cli/output.js';
import { launchMcpServer, profileNames } from '../mcp/launch.js';
import { bundleCommand } from './mcpBundle.js';

const MCP_OPTIONS = {
  profile: { type: 'string' as const, multiple: true },
  'allow-write': { type: 'boolean' as const },
  'keep-alive': { type: 'boolean' as const },
  root: { type: 'string' as const },
  out: { type: 'string' as const },
};

const SERVER_OPTIONS = ['profile', 'url', 'org', 'allow-write', 'keep-alive', 'root'] as const;

function refuseServerOptions(values: OptionValues): void {
  const given = SERVER_OPTIONS.filter((name) => values[name] !== undefined);
  if (given.length === 0) return;
  throw new UsageError(
    `"seatmap mcp bundle" does not take ${given.map((name) => `--${name}`).join(', ')}.`,
    'Install the bundle in Claude Desktop, then choose the profiles and the other settings there.',
  );
}

function requestedProfiles(values: OptionValues): string[] {
  const raw = values['profile'];
  const given: unknown[] = Array.isArray(raw) ? raw : [raw];
  return profileNames(given.filter((value): value is string => typeof value === 'string'));
}

function fileRoot(values: OptionValues): string {
  const requested = stringOption(values, 'root');
  if (requested === undefined) return process.cwd();

  const root = resolvePath(requested);
  if (statSync(root, { throwIfNoEntry: false })?.isDirectory() !== true) {
    throw new UsageError(`--root ${requested} is not a directory.`);
  }
  return root;
}

export async function mcpCommand(argv: readonly string[]): Promise<void> {
  const { positionals, values } = parseCommandArgs(argv, MCP_OPTIONS);
  const [subcommand] = positionals;

  if (subcommand === 'bundle') {
    configureOutput({ json: boolOption(values, 'json'), verbose: boolOption(values, 'verbose') });
    refuseServerOptions(values);
    bundleCommand(values);
    return;
  }

  if (subcommand !== undefined) {
    throw new UsageError(
      `Unknown subcommand "${subcommand}"`,
      'Usage: seatmap mcp [options], or seatmap mcp bundle [--out <file>]',
    );
  }

  configureOutput({ json: true, verbose: boolOption(values, 'verbose') });

  await launchMcpServer(
    {
      profiles: requestedProfiles(values),
      url: stringOption(values, 'url'),
      org: numberOption(values, 'org'),
      allowWrite: boolOption(values, 'allow-write'),
      keepAlive: boolOption(values, 'keep-alive'),
      root: fileRoot(values),
    },
    process.stdin,
    process.stdout,
  );
}
