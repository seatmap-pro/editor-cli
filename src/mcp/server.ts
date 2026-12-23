import { AuthError, CliError, describeError } from '../cli/errors.js';
import { packageVersion } from '../cli/version.js';
import { SECTION_LAYOUT_GUIDANCE } from '../schema/layoutGuidance.js';
import {
  INVALID_PARAMS,
  METHOD_NOT_FOUND,
  RpcError,
  resultResponse,
  serveStdio,
} from './protocol.js';
import type { JsonRpcResponse, RequestHandler } from './protocol.js';
import { describeSlots, openSession, selectedSlot, signInAdvice } from './sessions.js';
import type { McpSession, ProfileSlot } from './sessions.js';
import { availableTools, findTool, listedInputSchema } from './tools.js';
import type { McpContext } from './tools.js';

export const SERVER_NAME = 'seatmap-editor-cli';
export const SERVER_TITLE = 'Seatmap editor CLI';

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2024-11-05'] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

const SECRET_FIELD = /token|secret|password|credential|authorization|(private|api)_?key/i;

const INSTRUCTIONS = `Tools for a Seatmap.pro editor instance.

Reads go through the same REST API the editor UI uses, so they see exactly what the
signed-in user sees. seatmap_validate_spec compiles a build spec offline to check
its structure and seat counts before writing it.

${SECTION_LAYOUT_GUIDANCE}

Writes are disabled unless the operator turned them on when starting the server, and
a build against a production host is refused outright.

A tool that reports a missing or ended session names the "seatmap login" command that
restores it. The command opens the user's browser, where they sign in and allow it. When
you can run commands on the user's computer, tell them to look at the browser and then run
it in the background or with a time limit above ten minutes, which is how long it waits for
them. Otherwise give it to them to run in a terminal. Never ask for a password or for the
code the browser may show. Where the "seatmap" command is not installed, the same command
runs as "npx @seatmap.pro/editor-cli login ...".`;

function instructions(slots: readonly ProfileSlot[]): string {
  if (slots.length < 2) return INSTRUCTIONS;
  return `${INSTRUCTIONS}

This server is connected to several editor instances at once, one per stored profile.
When this connection opened they were: ${describeSlots(slots)}.
Every tool that reads or writes an editor takes a "profile" argument naming the one to
use. Never guess it: when the user has not said which environment they mean, ask.
seatmap_session without a "profile" reports all of them as they are now.`;
}

function negotiateVersion(requested: unknown): string {
  if (typeof requested !== 'string') return LATEST_PROTOCOL_VERSION;
  const supported: readonly string[] = SUPPORTED_PROTOCOL_VERSIONS;
  return supported.includes(requested) ? requested : LATEST_PROTOCOL_VERSION;
}

function describeToolFailure(error: unknown, session: McpSession | undefined): string {
  const described = describeError(error);
  if (error instanceof AuthError && session !== undefined) {
    return `${described}\n${signInAdvice(session.target)}`;
  }
  const hint = error instanceof CliError ? error.hint : undefined;
  return hint === undefined ? described : `${described}\n${hint}`;
}

interface ToolCallResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

function textResult(text: string, isError = false): ToolCallResult {
  return { content: [{ type: 'text', text }], isError };
}

function renderAnswer(value: unknown): string {
  return JSON.stringify(
    value,
    (field, inner: unknown) => (SECRET_FIELD.test(field) ? undefined : inner),
    2,
  );
}

async function callTool(
  params: Record<string, unknown>,
  context: McpContext,
): Promise<ToolCallResult> {
  const name = params['name'];
  if (typeof name !== 'string' || name.length === 0) {
    throw new RpcError(INVALID_PARAMS, 'tools/call requires a tool "name"');
  }

  const rawArguments = params['arguments'];
  const args =
    typeof rawArguments === 'object' && rawArguments !== null && !Array.isArray(rawArguments)
      ? (rawArguments as Record<string, unknown>)
      : {};

  const tool = findTool(name, context.allowWrite);
  let session: McpSession | undefined;

  try {
    if (tool.profile !== 'required') {
      return textResult(renderAnswer(await tool.run(args, context)));
    }

    const slot = selectedSlot(args, context.slots);
    const openOnce = (): McpSession => (session ??= openSession(slot));
    if (tool.authOptional !== true) openOnce().client.requireAuth();

    const value = await tool.run(args, {
      ...context,
      get client() {
        return openOnce().client;
      },
      get target() {
        return openOnce().target;
      },
    });
    return textResult(renderAnswer(value));
  } catch (error) {
    return textResult(describeToolFailure(error, session), true);
  }
}

export function createHandler(context: McpContext): RequestHandler {
  return async (request): Promise<JsonRpcResponse | undefined> => {
    const { id, method, params } = request;

    if (method.startsWith('notifications/')) return undefined;

    if (id === undefined) return undefined;

    switch (method) {
      case 'initialize':
        return resultResponse(id, {
          protocolVersion: negotiateVersion(params['protocolVersion']),
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, title: SERVER_TITLE, version: packageVersion() },
          instructions: instructions(context.slots),
        });

      case 'ping':
        return resultResponse(id, {});

      case 'tools/list':
        return resultResponse(id, {
          tools: availableTools(context.allowWrite).map((tool) => ({
            name: tool.name,
            title: tool.title,
            description: tool.description,
            inputSchema: listedInputSchema(tool, context.slots),
            annotations: { readOnlyHint: !tool.mutating, destructiveHint: tool.mutating },
          })),
        });

      case 'tools/call':
        return resultResponse(id, await callTool(params, context));

      default:
        throw new RpcError(METHOD_NOT_FOUND, `Unsupported method "${method}"`);
    }
  };
}

export async function serve(
  context: McpContext,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): Promise<void> {
  await serveStdio(createHandler(context), input, output);
}
