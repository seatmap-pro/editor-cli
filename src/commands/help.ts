import { bold, dim, info } from '../cli/output.js';
import { SECTION_LAYOUT_GUIDANCE } from '../schema/layoutGuidance.js';

const USAGE = `seatmap <command> [subcommand] [options]

Commands
  login                       Sign in through the browser and store a profile
  logout                      End the sign-in and drop the profile
  whoami                      Show the active profile, user and sign-in
  profiles [list|use <name>]  Inspect or switch stored profiles
  tokens [list]               List the personal access tokens of the account
  tokens revoke <id...>       Revoke personal access tokens

  orgs list                   List organizations (needs ROLE_SUPER_ADMIN)
  orgs show <id>              Show one organization
  orgs create --name <n> --email <e>
  orgs members <id>           List the members of an organization
  orgs add-user <id> <userId> Add an existing user, --role ROLE_ADMIN
  orgs move-tenant <id> <tenantId>
  orgs publisher <id> --enable|--disable
  orgs publish-venues <id> --enable|--disable
  orgs inventory <id> [--out <file>] [--viewbox]
  orgs regenerate-images <id> Enqueue preview generation for every schema
  orgs image-jobs <id> [--venue <id>] [--schema <id>]
  orgs tenants                List tenants

  library list                List venues published to the library
  library publish <id> --list|--unlist
  library copy <venueId...> --to <orgId> [--schema <id>]

  venues list                 List venues
  venues show <id>            Show one venue
  venues create --name <n>    Create a venue
  venues rename <id> --name <n> [--address <a>]
  venues move <id> --to-org <id>         Re-parent a venue and its schemas
  venues delete <id>          Delete a venue

  schemas list --venue <id>   List schemas in a venue
  schemas show <id> --venue   Show one schema
  schemas create --venue <id> --name <n>
  schemas rename <id> --venue <id> --name <n> [--publish|--draft]
  schemas delete <id> --venue <id>
  schemas export <id>         Dump the persisted seatmap as JSON
  schemas export-smp <id> --out <file>   Download the .smp export
  schemas import <file> --venue <id>     Import an .smp into a venue
  schemas move <id> --to-venue <id>      Re-parent a schema
  schemas transfer <id...> --to-venue <id> [--source-org <id>] [--target-org <id>]
  schemas references list <schemaId>
  schemas references upload <schemaId> <file...>   Upload SVG, PNG, JPEG, or PDF
  schemas references download <schemaId> <referenceId> --out <file>
  schemas references delete <schemaId> <referenceId>
  schemas map <id> [--out <bindings.json>] [--loose]   Match underlay shapes to sections
  schemas bind <id> <bindings.json> [--dry-run] [--backup <file>] [--out <payload.json>]   Bind underlay shapes to sections
  schemas bind <id> --restore <backup.json> [--dry-run] [--backup <file>]   Put back the underlay from a backup
  schemas labels <id> (<sections.json> | --ga) (--hide | --show) [--dry-run] [--backup <file>] [--out <payload.json>]   Hide or show section labels

  events list                 List events
  events show <id>            Show one event

  build <spec-file>           Compile a schema spec and push it to the editor

  mcp [--profile <name>]... [--keep-alive] [--allow-write] [--root <dir>]
                              Serve the Model Context Protocol over stdio
  mcp bundle [--out <file>]   Write a connector bundle (.mcpb) for Claude Desktop

Login options
  --no-browser                Print the sign-in link instead of opening a browser
  --email <email>             Sign in with a password, which is asked for, instead
                              of the browser
  --password <password>       The password for --email, for use in scripts
  --token-days <n>            Days the personal access token stays valid
                              (default: the longest the instance allows)
  --no-token                  Store an ordinary session instead of creating a
                              personal access token

Build options
  --venue <id>                Target an existing venue instead of the spec venue
  --schema <id>               Push into an existing schema instead of creating one
  --name <n>                  Override the schema name from the spec
  --dry-run                   Compile and report without calling the API
  --out <file>                Write the compiled seatmap payload to a file
  --replace                   Remove the existing contents of --schema first
  --force-delete              Permit removing seats that are already sold

MCP options
  --profile <name>            Repeat it, or separate names with commas, to serve
                              several stored profiles from one server
  --keep-alive                Renew ordinary sessions in the background while the
                              server runs; a personal access token needs none
  --allow-write               Expose the build tool; read-only without it
  --root <dir>                Directory that spec and underlay files are read from
                              (default: the working directory)
  --out <file>                Where "mcp bundle" writes the bundle
                              (default: seatmap-editor-<version>.mcpb)

Section placement
  ${SECTION_LAYOUT_GUIDANCE.replaceAll('\n', '\n  ')}

Global options
  --profile <name>            Stored profile to use (default: current)
  --url <base-url>            Override the API base URL
  --org <id>                  Act on behalf of an organization id
  --json                      Machine-readable output
  -y, --yes                   Skip interactive confirmations
  --force                     Permit mutations against a production host; let
                              logout drop a profile whose token was not revoked
  -v, --verbose               Log each HTTP request to stderr
  -h, --help                  Show this help
  -V, --version               Print the installed version

Environment
  SEATMAP_API_URL             Base URL, overrides the one the profile stores
  SEATMAP_PROFILE             Default profile name
  SEATMAP_TOKEN               Bearer token, used instead of a stored session
  SEATMAP_EMAIL               Email for a sign-in without a browser
  SEATMAP_PASSWORD            Password for a sign-in without a browser
  SEATMAP_CLI_CONFIG          Config file path
  SEATMAP_CLI_PRODUCTION_HOSTS  Extra hosts treated as production`;

export function helpCommand(): void {
  info(bold('Seatmap editor CLI'));
  info('');
  info(USAGE);
  info('');
  info(dim('Spec format, MCP setup and examples: https://github.com/seatmap-pro/editor-cli'));
}
