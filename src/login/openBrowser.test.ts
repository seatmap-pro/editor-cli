import { describe, expect, it } from 'vitest';
import { browserLauncher } from './openBrowser.js';

const LINK = 'https://editor.example.com/app/cli/sign-in?challenge=a&port=50000&state=b';

describe('browserLauncher', () => {
  it.each([
    ['darwin', {}, 'open', [LINK]],
    ['win32', {}, 'rundll32', ['url.dll,FileProtocolHandler', LINK]],
    ['linux', { DISPLAY: ':0' }, 'xdg-open', [LINK]],
    ['linux', { WAYLAND_DISPLAY: 'wayland-0' }, 'xdg-open', [LINK]],
    ['linux', { WSL_DISTRO_NAME: 'Ubuntu' }, 'xdg-open', [LINK]],
  ] as const)(
    'hands the whole link to the system on %s with %j',
    (platform, env, command, args) => {
      expect(browserLauncher(LINK, platform, env)).toEqual({ command, args });
    },
  );

  it.each([
    ['a Linux computer without a display', 'linux', {}],
    ['an SSH session', 'darwin', { SSH_CONNECTION: '192.0.2.1 50000 192.0.2.2 22' }],
    ['an SSH terminal', 'linux', { SSH_TTY: '/dev/pts/0', DISPLAY: ':0' }],
  ] as const)('opens nothing on %s', (_, platform, env) => {
    expect(browserLauncher(LINK, platform, env)).toBeUndefined();
  });
});
