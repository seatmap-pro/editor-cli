import { BUNDLE_ENV } from './bundleConfig.js';
import { SERVER_NAME } from './server.js';
import { TOOLS } from './tools.js';

export const BUNDLE_ENTRY_POINT = 'dist/mcp/bundleEntry.js';
export const BUNDLE_ICON = 'icon.png';

const PRIVACY_POLICY = 'https://seatmap.pro/privacy/';

const LONG_DESCRIPTION = `Connects Claude to one or more Seatmap.pro editor instances through the editor's own REST API, with the permissions of the signed-in user.

Claude can page through venues, schemas and events, list organizations for an administrator, summarize a stored seatmap, and validate a build spec offline. Building a schema is off until "Allow builds" is switched on, and a production instance is never written to.

Sign in from a terminal with "seatmap login --profile <name> --url <editor url>", once per instance, then list the profile names under "Profiles". The command opens your browser for the sign-in, and passwords never pass through Claude.`;

export function bundleManifest(version: string): Record<string, unknown> {
  return {
    manifest_version: '0.3',
    name: SERVER_NAME,
    display_name: 'Seatmap editor',
    version,
    description:
      'Inspect organizations, venues, schemas and events on Seatmap.pro editor instances, and validate or build seating schemas from a spec.',
    long_description: LONG_DESCRIPTION,
    author: { name: 'Seatmap.pro', url: 'https://seatmap.pro' },
    repository: { type: 'git', url: 'https://github.com/seatmap-pro/editor-cli' },
    homepage: 'https://seatmap.pro',
    documentation: 'https://github.com/seatmap-pro/editor-cli#readme',
    support: 'https://github.com/seatmap-pro/editor-cli/issues',
    icon: BUNDLE_ICON,
    server: {
      type: 'node',
      entry_point: BUNDLE_ENTRY_POINT,
      mcp_config: {
        command: 'node',
        args: [`\${__dirname}/${BUNDLE_ENTRY_POINT}`],
        env: {
          [BUNDLE_ENV.profiles]: '${user_config.profiles}',
          [BUNDLE_ENV.keepAlive]: '${user_config.keep_alive}',
          [BUNDLE_ENV.allowWrite]: '${user_config.allow_write}',
          [BUNDLE_ENV.specFolder]: '${user_config.spec_folder}',
        },
      },
    },
    tools: TOOLS.filter((tool) => !tool.mutating).map((tool) => ({
      name: tool.name,
      description: tool.title,
    })),
    tools_generated: TOOLS.some((tool) => tool.mutating),
    keywords: ['seatmap', 'seating chart', 'venue', 'ticketing'],
    license: 'MIT',
    privacy_policies: [PRIVACY_POLICY],
    compatibility: {
      platforms: ['darwin', 'win32', 'linux'],
      runtimes: { node: '>=22.0.0' },
    },
    user_config: {
      profiles: {
        type: 'string',
        title: 'Profiles',
        description:
          'Stored profiles to connect, separated by commas, for example "stage, prod". Leave empty to use the current profile.',
        required: false,
      },
      keep_alive: {
        type: 'boolean',
        title: 'Stay signed in',
        description:
          'Renew ordinary sessions in the background while Claude is open, so they do not expire between uses. A profile that holds a personal access token stays signed in without it.',
        default: true,
      },
      allow_write: {
        type: 'boolean',
        title: 'Allow builds',
        description:
          'Expose the tool that creates schemas from a spec. A production instance is refused either way.',
        default: false,
      },
      spec_folder: {
        type: 'directory',
        title: 'Spec folder',
        description:
          'Folder the connector may read spec and underlay files from. Leave empty to accept inline specs only.',
        required: false,
      },
    },
  };
}
