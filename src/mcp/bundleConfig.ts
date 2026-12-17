import { profileNames } from './launch.js';
import type { McpLaunchOptions } from './launch.js';

export const BUNDLE_ENV = {
  profiles: 'SEATMAP_BUNDLE_PROFILES',
  keepAlive: 'SEATMAP_BUNDLE_KEEP_ALIVE',
  allowWrite: 'SEATMAP_BUNDLE_ALLOW_WRITE',
  specFolder: 'SEATMAP_BUNDLE_SPEC_FOLDER',
} as const;

function setting(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  if (value === undefined || value.length === 0 || value.includes('${')) return undefined;
  return value;
}

function toggle(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const value = setting(env, name)?.toLowerCase();
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

export function bundleLaunchOptions(env: NodeJS.ProcessEnv): McpLaunchOptions {
  return {
    profiles: profileNames([setting(env, BUNDLE_ENV.profiles) ?? '']),
    allowWrite: toggle(env, BUNDLE_ENV.allowWrite, false),
    keepAlive: toggle(env, BUNDLE_ENV.keepAlive, true),
    root: setting(env, BUNDLE_ENV.specFolder),
  };
}
