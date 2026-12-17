import { isAbsolute, resolve as resolvePath } from 'node:path';
import { isEmpty, resolveSchema, resolveVenue, seatmapSize } from '../api/resolve.js';
import type { EventDTO, Page, SchemaDTO, SeatmapDTO, VenueDTO } from '../api/types.js';
import { utcMinute } from '../cli/time.js';
import { assertMutationAllowed, isProductionTarget } from '../config/guards.js';
import type { ResolvedTarget } from '../config/profiles.js';
import { overrideHint, signInCommand } from '../config/signIn.js';
import { AuthError, CliError, RefusedError, describeError } from '../cli/errors.js';
import { compileSpec } from '../schema/compile.js';
import { loadUnderlay, readSpecFile, STDIN_PATH } from '../schema/load.js';
import { parseSpec } from '../schema/spec.js';
import { BUILD_PLACEMENT_GUIDANCE } from '../schema/layoutGuidance.js';
import type { BuildSpec } from '../schema/spec.js';
import { listOrganizations } from './organizations.js';
import { INVALID_PARAMS, RpcError } from './protocol.js';
import { describeSlots, missingProfile, requestedSlot } from './sessions.js';
import type { McpSession, ProfileSlot } from './sessions.js';
import {
  optionalBoolean,
  optionalId,
  optionalString,
  pageIndex,
  pageSize,
  present,
  requireId,
} from './toolArgs.js';

const EXPIRES_SOON_MS = 7 * 24 * 60 * 60 * 1000;

export interface McpContext {
  slots: readonly ProfileSlot[];
  allowWrite: boolean;
  keepAlive: boolean;
  root: string | undefined;
}

export interface SessionContext extends McpContext, McpSession {}

export interface JsonSchemaProperty {
  type: string;
  description: string;
  enum?: string[];
}

export interface ToolInputSchema {
  type: 'object';
  properties: Record<string, JsonSchemaProperty>;
  required?: string[];
}

interface ToolBase {
  name: string;
  title: string;
  description: string;
  inputSchema: ToolInputSchema;
  mutating: boolean;
}

export interface SessionTool extends ToolBase {
  profile: 'required';
  authOptional?: boolean;
  run: (args: Record<string, unknown>, context: SessionContext) => Promise<unknown>;
}

export interface ServerTool extends ToolBase {
  profile: 'optional' | 'unused';
  run: (args: Record<string, unknown>, context: McpContext) => Promise<unknown>;
}

export type ToolDefinition = SessionTool | ServerTool;

async function resolveSpec(
  args: Record<string, unknown>,
  context: McpContext,
): Promise<{ spec: BuildSpec; source: string }> {
  const hasPath = present(args, 'path');
  const hasInline = present(args, 'spec');

  if (hasPath && hasInline) {
    throw new RpcError(INVALID_PARAMS, 'Pass either "spec" or "path", not both');
  }
  if (!hasPath && !hasInline) {
    throw new RpcError(INVALID_PARAMS, 'Pass one of "spec" or "path"');
  }

  if (hasPath) {
    const path = optionalString(args, 'path') as string;
    if (path === STDIN_PATH) {
      throw new RpcError(INVALID_PARAMS, 'stdin is the MCP transport and cannot carry a spec');
    }
    const root = fileRoot(context, 'a spec "path"');
    const absolute = isAbsolute(path) ? path : resolvePath(root, path);
    const raw = await readSpecFile(absolute, { containWithin: root });
    return {
      spec: loadUnderlay(parseSpec(raw), absolute, { containWithin: root }),
      source: absolute,
    };
  }

  const spec = parseSpec(args['spec']);
  if (spec.underlay?.file === undefined) return { spec, source: 'inline' };

  const root = fileRoot(context, 'an underlay "file"');
  return {
    spec: loadUnderlay(spec, 'inline', { baseDir: root, containWithin: root }),
    source: 'inline',
  };
}

function fileRoot(context: McpContext, what: string): string {
  if (context.root === undefined) {
    throw new RefusedError(
      `This server has no directory to read files from, so ${what} is unavailable.`,
      'Pass the spec inline as "spec", with any artwork in "underlay.svg", or give the server a directory to read from.',
    );
  }
  return context.root;
}

function signInKind(target: ResolvedTarget, withPersonalToken: boolean): string {
  if (target.override === 'token') return 'SEATMAP_TOKEN';
  return withPersonalToken ? 'personal access token' : 'session';
}

function signInDetails(
  { client, target }: McpSession,
  context: McpContext,
): Record<string, unknown> {
  const expiresAt = client.sessionExpiresAt();
  const withPersonalToken = client.personalToken() !== undefined;
  const details = {
    signedInWith: signInKind(target, withPersonalToken),
    sessionExpiresAt: expiresAt === undefined ? null : new Date(expiresAt).toISOString(),
    keptAlive:
      context.keepAlive && !withPersonalToken && client.freshestRefreshToken() !== undefined,
  };

  const expiresSoon = expiresAt !== undefined && expiresAt - Date.now() <= EXPIRES_SOON_MS;
  if (!withPersonalToken || !expiresSoon) return details;
  return {
    ...details,
    notice:
      `This sign-in ends at ${utcMinute(expiresAt)}. The user can start a new one in a terminal with: ` +
      signInCommand(target.profileName, target.baseUrl),
  };
}

async function describeSession(
  slot: ProfileSlot,
  context: McpContext,
): Promise<Record<string, unknown>> {
  const session = slot.session();
  if (session === undefined) {
    return {
      profile: slot.name,
      baseUrl: null,
      orgId: null,
      production: null,
      authenticated: false,
      writesEnabled: context.allowWrite,
      user: null,
      problem: missingProfile(slot.name),
      signIn: signInCommand(slot.name, undefined),
    };
  }

  const { client, target } = session;
  const report = {
    profile: target.profileName,
    baseUrl: target.baseUrl,
    orgId: target.orgId ?? null,
    production: isProductionTarget(target.baseUrl),
    authenticated: client.hasSession(),
    writesEnabled: context.allowWrite,
  };
  const signIn = overrideHint(target) ?? signInCommand(target.profileName, target.baseUrl);
  if (!report.authenticated) return { ...report, user: null, signIn };

  try {
    const response = await client.currentUser();
    return { ...report, user: response.user ?? null, ...signInDetails(session, context) };
  } catch (error) {
    const failed = { ...report, user: null, problem: describeError(error) };
    return error instanceof AuthError ? { ...failed, authenticated: false, signIn } : failed;
  }
}

function summarizeSpec(spec: BuildSpec): Record<string, unknown> {
  const compiled = compileSpec(spec);
  const background = compiled.seatmap.vectorBackground;
  return {
    schemaName: spec.schema.name,
    venueName: spec.venue?.name ?? null,
    stats: compiled.stats,
    underlay: background
      ? {
          width: background.width,
          height: background.height,
          x: background.x,
          y: background.y,
          scale: background.scale,
          bytes: background.backgroundSvg.length,
        }
      : null,
  };
}

const SPEC_PROPERTIES: Record<string, JsonSchemaProperty> = {
  spec: {
    type: 'object',
    description:
      'The build spec inline. Mutually exclusive with "path". Section positions are explicit; editor snapping preferences are not spec fields.',
  },
  path: {
    type: 'string',
    description:
      'Path to a JSON spec file, absolute or relative to the directory the server reads files from: the one it was started in, unless it was given another. JavaScript module specs are rejected here.',
  },
};

const SEARCH_PROPERTY: JsonSchemaProperty = {
  type: 'string',
  description: 'Case-insensitive name filter.',
};

const LIMIT_PROPERTY: JsonSchemaProperty = {
  type: 'number',
  description: 'Maximum rows to return. Defaults to 50.',
};

const PAGE_PROPERTY: JsonSchemaProperty = {
  type: 'number',
  description: 'Zero-based page index. Defaults to 0.',
};

const PAGE_PROPERTIES: Record<string, JsonSchemaProperty> = {
  search: SEARCH_PROPERTY,
  limit: LIMIT_PROPERTY,
  page: PAGE_PROPERTY,
};

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: 'seatmap_session',
    title: 'Describe the session',
    description:
      'Report each editor instance this server talks to: the stored profile behind it, whether it counts as production, whether it is signed in, with what and until when, and whether write tools are enabled. A profile that is not signed in comes with the command that signs it in.',
    inputSchema: { type: 'object', properties: {} },
    mutating: false,
    profile: 'optional',
    run: async (args, context) => {
      const requested = requestedSlot(args, context.slots);
      if (requested !== undefined) return describeSession(requested, context);

      const [only, ...others] = context.slots;
      if (only !== undefined && others.length === 0) return describeSession(only, context);

      return {
        profiles: await Promise.all(context.slots.map((slot) => describeSession(slot, context))),
      };
    },
  },
  {
    name: 'seatmap_list_venues',
    title: 'List venues',
    description: 'List the venues visible to the current session, newest page first.',
    inputSchema: { type: 'object', properties: PAGE_PROPERTIES },
    mutating: false,
    profile: 'required',
    run: async (args, context) => {
      const page = await context.client.getJson<Page<VenueDTO>>('/api/venues/', {
        query: {
          search: optionalString(args, 'search'),
          size: pageSize(args, 50),
          page: pageIndex(args),
        },
      });
      return { total: page.totalElements ?? null, venues: page.content ?? [] };
    },
  },
  {
    name: 'seatmap_list_schemas',
    title: 'List schemas in a venue',
    description: 'List the seating schemas that belong to one venue.',
    inputSchema: {
      type: 'object',
      properties: {
        venueId: { type: 'number', description: 'Venue to list schemas for.' },
        search: SEARCH_PROPERTY,
        limit: { type: 'number', description: 'Maximum rows to return. Defaults to 100.' },
      },
      required: ['venueId'],
    },
    mutating: false,
    profile: 'required',
    run: async (args, context) => {
      const venueId = requireId(args, 'venueId');
      const page = await context.client.getJson<Page<SchemaDTO>>(
        `/api/venues/${venueId}/schemas/`,
        {
          query: {
            search: optionalString(args, 'search'),
            size: pageSize(args, 100),
          },
        },
      );
      return { venueId, total: page.totalElements ?? null, schemas: page.content ?? [] };
    },
  },
  {
    name: 'seatmap_get_schema',
    title: 'Show one schema',
    description: 'Fetch the metadata of a single schema: name, draft state, seat counts.',
    inputSchema: {
      type: 'object',
      properties: {
        venueId: { type: 'number', description: 'Venue that owns the schema.' },
        schemaId: { type: 'number', description: 'Schema to fetch.' },
      },
      required: ['venueId', 'schemaId'],
    },
    mutating: false,
    profile: 'required',
    run: async (args, context) => {
      const venueId = requireId(args, 'venueId');
      const schemaId = requireId(args, 'schemaId');
      return context.client.getJson<SchemaDTO>(`/api/venues/${venueId}/schemas/${schemaId}`);
    },
  },
  {
    name: 'seatmap_schema_summary',
    title: 'Summarize a persisted seatmap',
    description:
      'Count the sections, rows, seats and shapes stored against a schema, and report its view box. Returns counts rather than the seatmap itself, which can be megabytes.',
    inputSchema: {
      type: 'object',
      properties: { schemaId: { type: 'number', description: 'Schema to summarize.' } },
      required: ['schemaId'],
    },
    mutating: false,
    profile: 'required',
    run: async (args, context) => {
      const schemaId = requireId(args, 'schemaId');
      const seatmap = await context.client.getJson<SeatmapDTO>(`/api/seatmap/${schemaId}/`);
      const sectors = seatmap.sectors ?? [];
      return {
        schemaId,
        sections: sectors.length,
        gaSections: sectors.filter((sector) => sector.ga === true).length,
        rows: (seatmap.rows ?? []).length,
        seats: (seatmap.seats ?? []).length,
        shapes: (seatmap.shapes ?? []).length,
        hasVectorBackground:
          seatmap.vectorBackground !== undefined && seatmap.vectorBackground !== null,
        clientViewBox: seatmap.clientViewBox ?? null,
      };
    },
  },
  {
    name: 'seatmap_list_events',
    title: 'List events',
    description: 'List events visible to the current session, optionally filtered by schema.',
    inputSchema: {
      type: 'object',
      properties: {
        schemaId: { type: 'number', description: 'Only events on this schema.' },
        venueId: { type: 'number', description: 'Only events at this venue.' },
        status: { type: 'string', description: 'Only events in this status.' },
        search: SEARCH_PROPERTY,
        limit: LIMIT_PROPERTY,
      },
    },
    mutating: false,
    profile: 'required',
    run: async (args, context) => {
      const page = await context.client.getJson<Page<EventDTO>>('/api/events', {
        query: {
          schemaId: optionalId(args, 'schemaId'),
          venueId: optionalId(args, 'venueId'),
          status: optionalString(args, 'status'),
          search: optionalString(args, 'search'),
          size: pageSize(args, 50),
        },
      });
      return { total: page.totalElements ?? null, events: page.content ?? [] };
    },
  },
  {
    name: 'seatmap_list_organizations',
    title: 'List organizations',
    description:
      'Page through the organizations of the instance with their tenant and their venue, schema and user counts. Needs a user that holds ROLE_SUPER_ADMIN.',
    inputSchema: {
      type: 'object',
      properties: {
        ...PAGE_PROPERTIES,
        tenantId: { type: 'number', description: 'Only organizations of this tenant.' },
      },
    },
    mutating: false,
    profile: 'required',
    run: (args, context) => listOrganizations(args, context),
  },
  {
    name: 'seatmap_validate_spec',
    title: 'Validate and compile a spec',
    description: `Validate a build spec and compile it to a seatmap payload without contacting the editor service. Returns per-section row and seat counts. ${BUILD_PLACEMENT_GUIDANCE}`,
    inputSchema: { type: 'object', properties: SPEC_PROPERTIES },
    mutating: false,
    profile: 'unused',
    run: async (args, context) => {
      const { spec, source } = await resolveSpec(args, context);
      return { source, ...summarizeSpec(spec) };
    },
  },
  {
    name: 'seatmap_build',
    title: 'Build a schema from a spec',
    description: `Compile a build spec and push it to the editor service, creating the venue and schema when they do not exist. Listed only when the operator has turned writes on, and always refuses a production target. ${BUILD_PLACEMENT_GUIDANCE}`,
    inputSchema: {
      type: 'object',
      properties: {
        ...SPEC_PROPERTIES,
        venueId: { type: 'number', description: 'Push into this venue instead of the spec venue.' },
        schemaId: {
          type: 'number',
          description: 'Push into this existing schema instead of creating one.',
        },
        name: { type: 'string', description: 'Override the schema name from the spec.' },
        dryRun: {
          type: 'boolean',
          description: 'Compile and report without writing anything. Defaults to false.',
        },
      },
    },
    mutating: true,
    profile: 'required',
    authOptional: true,
    run: async (args, context) => {
      const { spec, source } = await resolveSpec(args, context);
      const dryRun = optionalBoolean(args, 'dryRun');
      const explicitVenue = optionalId(args, 'venueId');
      const explicitSchema = optionalId(args, 'schemaId');
      const schemaName = optionalString(args, 'name');

      if (dryRun) return { source, applied: false, ...summarizeSpec(spec) };

      context.client.requireAuth();
      assertMutationAllowed({
        baseUrl: context.target.baseUrl,
        action: `build schema "${spec.schema.name}"`,
        force: false,
        hint: 'This server never writes to a production host.',
      });

      const compiled = compileSpec(spec);

      if (explicitSchema !== undefined) {
        const existing = await seatmapSize(context.client, explicitSchema);
        if (!isEmpty(existing)) {
          throw new CliError(
            `Schema ${explicitSchema} already holds ${existing.sectors} sections, ` +
              `${existing.rows} rows, ${existing.seats} seats and ${existing.shapes} shapes.`,
            1,
            'The service matches rows and seats by numeric id, so a second build would ' +
              'duplicate them instead of replacing them, while shapes would be replaced. ' +
              'Build into a new schema, or run ' +
              '"seatmap build --schema <id> --replace" from a terminal.',
          );
        }
      }

      const venue =
        explicitSchema === undefined
          ? await resolveVenue(
              context.client,
              spec,
              explicitVenue,
              'Pass "venueId", or give the spec a "venue" block.',
            )
          : { id: explicitVenue, created: false };

      const schema = await resolveSchema(
        context.client,
        spec,
        venue.id ?? 0,
        explicitSchema,
        schemaName,
      );

      await context.client.putJson<SeatmapDTO>(`/api/seatmap/${schema.id}/`, compiled.seatmap);

      return {
        source,
        applied: true,
        venueId: venue.id ?? null,
        venueCreated: venue.created,
        schemaId: schema.id,
        schemaCreated: schema.created,
        stats: compiled.stats,
      };
    },
  },
];

function profileProperty(tool: ToolDefinition, slots: readonly ProfileSlot[]): JsonSchemaProperty {
  const served = describeSlots(slots);
  return {
    type: 'string',
    enum: slots.map((slot) => slot.name),
    description:
      tool.profile === 'optional'
        ? `Report only this profile. Omit it to report every profile the server is connected to: ${served}.`
        : `Stored profile, and so editor instance, to act on: ${served}. Never guess it; ask the user which environment they mean when it is not clear.`,
  };
}

export function listedInputSchema(
  tool: ToolDefinition,
  slots: readonly ProfileSlot[],
): ToolInputSchema {
  if (slots.length < 2 || tool.profile === 'unused') return tool.inputSchema;

  const required = [
    ...(tool.profile === 'required' ? ['profile'] : []),
    ...(tool.inputSchema.required ?? []),
  ];
  return {
    type: 'object',
    properties: { profile: profileProperty(tool, slots), ...tool.inputSchema.properties },
    ...(required.length > 0 ? { required } : {}),
  };
}

export function availableTools(allowWrite: boolean): readonly ToolDefinition[] {
  return allowWrite ? TOOLS : TOOLS.filter((tool) => !tool.mutating);
}

export function findTool(name: string, allowWrite: boolean): ToolDefinition {
  const tool = TOOLS.find((candidate) => candidate.name === name);
  if (!tool) throw new RpcError(INVALID_PARAMS, `Unknown tool "${name}"`);
  if (tool.mutating && !allowWrite) {
    throw new RpcError(
      INVALID_PARAMS,
      `"${name}" writes to the editor service and this server is read-only. Writes are the operator's to turn on: --allow-write on the command line, or "Allow builds" in the connector's settings.`,
    );
  }
  return tool;
}
