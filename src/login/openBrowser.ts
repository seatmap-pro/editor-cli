import { spawn } from 'node:child_process';

export interface BrowserLauncher {
  command: string;
  args: string[];
}

export function browserLauncher(
  url: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): BrowserLauncher | undefined {
  if (env.SSH_CONNECTION || env.SSH_TTY) return undefined;
  if (platform === 'darwin') return { command: 'open', args: [url] };
  if (platform === 'win32') {
    return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
  }
  const hasDisplay = env.DISPLAY || env.WAYLAND_DISPLAY || env.WSL_DISTRO_NAME;
  return hasDisplay ? { command: 'xdg-open', args: [url] } : undefined;
}

export function openBrowser(url: string): boolean {
  const launcher = browserLauncher(url);
  if (launcher === undefined) return false;
  const opening = spawn(launcher.command, launcher.args, { stdio: 'ignore', detached: true });
  opening.on('error', () => undefined);
  opening.unref();
  return true;
}
