import type { ResolvedTarget } from './profiles.js';

export const SCRIPTED_SIGN_IN =
  'A script can pass --email and --password, or set SEATMAP_EMAIL and SEATMAP_PASSWORD.';

function shellWord(value: string): string {
  return /^[\w.:/@%+-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

export function signInCommand(profile: string, baseUrl: string | undefined): string {
  const url = baseUrl === undefined ? '<editor url>' : shellWord(baseUrl);
  return `seatmap login --profile ${shellWord(profile)} --url ${url}`;
}

export function signOutCommand(profile: string): string {
  return `seatmap logout --profile ${shellWord(profile)}`;
}

export function listTokensCommand(profile: string): string {
  return `seatmap tokens --profile ${shellWord(profile)}`;
}

export function overrideHint(target: ResolvedTarget): string | undefined {
  switch (target.override) {
    case undefined:
      return undefined;
    case 'token':
      return 'Set a valid token in SEATMAP_TOKEN, or unset it to use a stored profile.';
    case 'url':
      return (
        `The profile "${target.profileName}" belongs to another instance. ` +
        'Drop --url and SEATMAP_API_URL to use it, or sign in to this one under a profile of its own: ' +
        `seatmap login --profile <name> --url ${shellWord(target.baseUrl)}`
      );
  }
}
