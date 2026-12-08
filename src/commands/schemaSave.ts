import { writeFileSync } from 'node:fs';
import { stringOption } from '../cli/args.js';
import { confirm } from '../cli/confirm.js';
import { IndeterminateError, leavesWriteUnconfirmed } from '../cli/errors.js';
import { assertMutationAllowed } from '../config/guards.js';
import type { CommandContext } from './context.js';
import type { SeatmapDTO } from '../api/types.js';

export const fetchSeatmap = (context: CommandContext, schemaId: number): Promise<SeatmapDTO> =>
  context.client.getJson<SeatmapDTO>(`/api/seatmap/${schemaId}/`);

export function writeBackup(
  context: CommandContext,
  schemaId: number,
  seatmap: SeatmapDTO,
): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const path = stringOption(context.values, 'backup') ?? `schema-${schemaId}-${stamp}.json`;
  writeFileSync(path, `${JSON.stringify(seatmap, null, 2)}\n`, { flag: 'wx' });
  return path;
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export async function saveSeatmap(
  context: CommandContext,
  schemaId: number,
  payload: SeatmapDTO,
  undo: string,
): Promise<SeatmapDTO> {
  try {
    await context.client.putJson<SeatmapDTO>(`/api/seatmap/${schemaId}/`, payload, {
      longRunning: true,
    });
  } catch (error) {
    if (!leavesWriteUnconfirmed(error)) throw error;
    throw new IndeterminateError(
      error instanceof IndeterminateError
        ? error.message
        : `${reasonOf(error)}. The save may have been applied anyway.`,
      `Read schema ${schemaId} back before retrying. ${undo}`,
    );
  }
  try {
    return await fetchSeatmap(context, schemaId);
  } catch (error) {
    throw new IndeterminateError(
      `Saved schema ${schemaId}, but reading it back failed: ${reasonOf(error)}`,
      `Check the schema before retrying. ${undo}`,
    );
  }
}

export function confirmWrite(
  context: CommandContext,
  action: string,
  question: string,
): Promise<void> {
  assertMutationAllowed({ baseUrl: context.target.baseUrl, action, force: context.force });
  return confirm({ question, assumeYes: context.yes });
}
