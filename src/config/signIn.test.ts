import { describe, expect, it } from 'vitest';
import type { ResolvedTarget } from './profiles.js';
import { overrideHint, signInCommand } from './signIn.js';

function target(override: ResolvedTarget['override']): ResolvedTarget {
  return {
    profileName: 'stage',
    baseUrl: 'https://other.example.test',
    token: undefined,
    refreshToken: undefined,
    orgId: undefined,
    override,
  };
}

describe('signInCommand', () => {
  it('names the profile and its instance', () => {
    expect(signInCommand('stage', 'https://editor.example.test')).toBe(
      'seatmap login --profile stage --url https://editor.example.test',
    );
  });

  it('leaves the URL open when the instance is unknown', () => {
    expect(signInCommand('stage', undefined)).toBe(
      'seatmap login --profile stage --url <editor url>',
    );
  });

  it('quotes a profile name the shell would split', () => {
    expect(signInCommand("ops team's", 'https://editor.example.test')).toBe(
      `seatmap login --profile 'ops team'\\''s' --url https://editor.example.test`,
    );
  });
});

describe('overrideHint', () => {
  it('has nothing to add for a profile that is used as it is stored', () => {
    expect(overrideHint(target(undefined))).toBeUndefined();
  });

  it('asks for another token when the environment supplied it', () => {
    const hint = overrideHint(target('token'));

    expect(hint).toContain('SEATMAP_TOKEN');
    expect(hint).not.toContain('seatmap login');
  });

  it('never suggests signing the profile in to the instance that overrides its own', () => {
    const hint = overrideHint(target('url'));

    expect(hint).toContain('"stage" belongs to another instance');
    expect(hint).toContain('seatmap login --profile <name> --url https://other.example.test');
    expect(hint).not.toContain('--profile stage');
  });
});
