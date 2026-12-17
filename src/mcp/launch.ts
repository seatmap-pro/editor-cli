import { clientFor } from '../api/targetClient.js';
import { UsageError } from '../cli/errors.js';
import { environmentValue, resolveProfileName, resolveTarget } from '../config/profiles.js';
import { startKeepAlive } from './keepAlive.js';
import { serve } from './server.js';
import { fixedSlot, storedSlot } from './sessions.js';
import type { ProfileSlot } from './sessions.js';

export interface McpLaunchOptions {
  profiles: readonly string[];
  url?: string;
  org?: number;
  allowWrite: boolean;
  keepAlive: boolean;
  root: string | undefined;
}

const SINGLE_TARGET_VARIABLES = ['SEATMAP_API_URL', 'SEATMAP_TOKEN'] as const;

export function profileNames(values: readonly string[]): string[] {
  const names = values
    .flatMap((value) => value.split(','))
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  return [...new Set(names)];
}

function singleTargetVariable(): string | undefined {
  return SINGLE_TARGET_VARIABLES.find((name) => environmentValue(name) !== undefined);
}

export function profileSlots(options: McpLaunchOptions): ProfileSlot[] {
  const variable = singleTargetVariable();

  if (options.profiles.length > 1) {
    if (options.url !== undefined || options.org !== undefined) {
      throw new UsageError(
        '--url and --org name one target and cannot be combined with several profiles.',
        'Each profile carries its own URL and organization, set by "seatmap login --profile <name> --url <url> --org <id>".',
      );
    }
    if (variable !== undefined) {
      throw new UsageError(
        `${variable} names one target and cannot be combined with several profiles.`,
        `Unset ${variable}, or serve a single profile.`,
      );
    }
    return options.profiles.map(storedSlot);
  }

  const explicit = options.profiles[0];
  if (options.url === undefined && options.org === undefined && variable === undefined) {
    return [storedSlot(resolveProfileName(explicit))];
  }

  const target = resolveTarget({ profile: explicit, url: options.url, org: options.org });
  return [fixedSlot({ target, client: clientFor(target) })];
}

export async function launchMcpServer(
  options: McpLaunchOptions,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): Promise<void> {
  const slots = profileSlots(options);
  const keepAlive = options.keepAlive ? startKeepAlive(slots) : undefined;

  try {
    await serve(
      { slots, allowWrite: options.allowWrite, keepAlive: options.keepAlive, root: options.root },
      input,
      output,
    );
  } finally {
    keepAlive?.stop();
  }
}
