import { describe, expect, it } from 'vitest';
import { BUNDLE_ENV, bundleLaunchOptions } from './bundleConfig.js';

describe('bundleLaunchOptions', () => {
  it('serves the current profile, read-only and kept alive, when nothing is set', () => {
    expect(bundleLaunchOptions({})).toEqual({
      profiles: [],
      allowWrite: false,
      keepAlive: true,
      root: undefined,
    });
  });

  it('reads the settings the host filled in', () => {
    expect(
      bundleLaunchOptions({
        [BUNDLE_ENV.profiles]: 'stage, live',
        [BUNDLE_ENV.keepAlive]: 'false',
        [BUNDLE_ENV.allowWrite]: 'true',
        [BUNDLE_ENV.specFolder]: '/home/ops/specs',
      }),
    ).toEqual({
      profiles: ['stage', 'live'],
      allowWrite: true,
      keepAlive: false,
      root: '/home/ops/specs',
    });
  });

  it('treats a placeholder the host left unfilled as unset', () => {
    expect(
      bundleLaunchOptions({
        [BUNDLE_ENV.profiles]: '${user_config.profiles}',
        [BUNDLE_ENV.keepAlive]: '${user_config.keep_alive}',
        [BUNDLE_ENV.allowWrite]: '${user_config.allow_write}',
        [BUNDLE_ENV.specFolder]: '${user_config.spec_folder}',
      }),
    ).toEqual({ profiles: [], allowWrite: false, keepAlive: true, root: undefined });
  });

  it('treats blank settings as unset', () => {
    expect(
      bundleLaunchOptions({ [BUNDLE_ENV.profiles]: '  ', [BUNDLE_ENV.specFolder]: '' }),
    ).toMatchObject({ profiles: [], root: undefined });
  });

  it.each(['yes', '1', 'on', 'TRUE '])(
    'allows builds only for a plain true, as for %j',
    (value) => {
      const allowed = bundleLaunchOptions({ [BUNDLE_ENV.allowWrite]: value }).allowWrite;
      expect(allowed).toBe(value.trim().toLowerCase() === 'true');
    },
  );
});
