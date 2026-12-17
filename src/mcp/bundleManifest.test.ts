import { describe, expect, it } from 'vitest';
import { BUNDLE_ENV, bundleLaunchOptions } from './bundleConfig.js';
import { BUNDLE_ENTRY_POINT, bundleManifest } from './bundleManifest.js';
import type { McpLaunchOptions } from './launch.js';
import { TOOLS } from './tools.js';

interface Manifest {
  manifest_version: string;
  name: string;
  version: string;
  description: string;
  author: { name: string };
  icon: string;
  server: {
    type: string;
    entry_point: string;
    mcp_config: { command: string; args: string[]; env: Record<string, string> };
  };
  tools: Array<{ name: string; description: string }>;
  tools_generated: boolean;
  privacy_policies: string[];
  user_config: Record<
    string,
    { type: string; title: string; description: string; default?: unknown; required?: boolean }
  >;
}

const manifest = bundleManifest('1.2.3') as unknown as Manifest;

describe('bundleManifest', () => {
  it('carries the fields a bundle manifest requires', () => {
    expect(manifest.manifest_version).toBe('0.3');
    expect(manifest.name).toMatch(/^[a-z0-9-]+$/);
    expect(manifest.version).toBe('1.2.3');
    expect(manifest.description.length).toBeGreaterThan(0);
    expect(manifest.author.name.length).toBeGreaterThan(0);
  });

  it('starts the compiled entry point with node', () => {
    expect(manifest.server.type).toBe('node');
    expect(manifest.server.entry_point).toBe(BUNDLE_ENTRY_POINT);
    expect(manifest.server.mcp_config.command).toBe('node');
    expect(manifest.server.mcp_config.args).toEqual([`\${__dirname}/${BUNDLE_ENTRY_POINT}`]);
  });

  it('lists the tools every configuration serves', () => {
    const alwaysServed = TOOLS.filter((tool) => !tool.mutating).map((tool) => tool.name);
    expect(manifest.tools.map((tool) => tool.name)).toEqual(alwaysServed);
    expect(alwaysServed).toContain('seatmap_list_venues');
  });

  it('flags the tools a setting adds instead of listing them', () => {
    expect(manifest.tools.map((tool) => tool.name)).not.toContain('seatmap_build');
    expect(manifest.tools_generated).toBe(true);
  });

  it('links the privacy policy of the service it connects to', () => {
    expect(manifest.privacy_policies).toHaveLength(1);
    expect(manifest.privacy_policies[0]).toMatch(/^https:\/\/seatmap\.pro\//);
  });

  it('gives the entry point one variable for each setting', () => {
    const { env } = manifest.server.mcp_config;
    const placeholders = Object.keys(manifest.user_config).map((key) => `\${user_config.${key}}`);

    expect(Object.keys(env).sort()).toEqual(Object.values(BUNDLE_ENV).sort());
    expect(Object.values(env).sort()).toEqual(placeholders.sort());
  });

  it('hands each setting to the option it is meant for', () => {
    const launchedWith = (settings: Record<string, string>): McpLaunchOptions => {
      const filled = Object.entries(manifest.server.mcp_config.env).map(([name, placeholder]) => [
        name,
        placeholder.replace(
          /^\$\{user_config\.(\w+)\}$/,
          (_all, key: string) => settings[key] ?? '',
        ),
      ]);
      return bundleLaunchOptions(Object.fromEntries(filled) as NodeJS.ProcessEnv);
    };
    const settings = { profiles: 'stage, live', spec_folder: '/specs' };
    const shared = { profiles: ['stage', 'live'], root: '/specs' };

    expect(launchedWith({ ...settings, keep_alive: 'true', allow_write: 'false' })).toEqual({
      ...shared,
      keepAlive: true,
      allowWrite: false,
    });
    expect(launchedWith({ ...settings, keep_alive: 'false', allow_write: 'true' })).toEqual({
      ...shared,
      keepAlive: false,
      allowWrite: true,
    });
  });

  it('describes every setting and requires none', () => {
    for (const setting of Object.values(manifest.user_config)) {
      expect(['string', 'number', 'boolean', 'directory', 'file']).toContain(setting.type);
      expect(setting.title.length).toBeGreaterThan(0);
      expect(setting.description.length).toBeGreaterThan(0);
      expect(setting.required ?? false).toBe(false);
    }
  });

  it('keeps builds off and background renewal on by default', () => {
    expect(manifest.user_config['allow_write']?.default).toBe(false);
    expect(manifest.user_config['keep_alive']?.default).toBe(true);
  });
});
