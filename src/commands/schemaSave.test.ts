import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../api/client.js';
import type { SeatmapDTO } from '../api/types.js';
import { ApiError, EXIT_INDETERMINATE, IndeterminateError } from '../cli/errors.js';
import type { CommandContext } from './context.js';
import { saveSeatmap } from './schemaSave.js';

const SAVED: SeatmapDTO = { sectors: [], rows: [], seats: [] };
const UNDO = 'Undo with: seatmap schemas bind 5 --restore backup.json';

function contextWith(
  putJson: () => Promise<unknown>,
  getJson: () => Promise<unknown> = () => Promise.resolve(SAVED),
) {
  const put = vi.fn(putJson);
  const client = { putJson: put, getJson: vi.fn(getJson) } as unknown as ApiClient;
  return { context: { client } as unknown as CommandContext, put };
}

const failureOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('saveSeatmap', () => {
  it('sends a long-running PUT and returns the schema as read back', async () => {
    const { context, put } = contextWith(() => Promise.resolve({}));

    await expect(saveSeatmap(context, 5, SAVED, UNDO)).resolves.toBe(SAVED);
    expect(put).toHaveBeenCalledWith('/api/seatmap/5/', SAVED, { longRunning: true });
  });

  it('reports a gateway failure as a save that may have been applied', async () => {
    const { context } = contextWith(() =>
      Promise.reject(new ApiError('PUT', '/api/seatmap/5/', 504, '<html>timeout</html>')),
    );

    const error = await failureOf(saveSeatmap(context, 5, SAVED, UNDO));

    expect(error).toBeInstanceOf(IndeterminateError);
    expect(error).toMatchObject({
      exitCode: EXIT_INDETERMINATE,
      message: 'PUT /api/seatmap/5/ failed with HTTP 504. The save may have been applied anyway.',
      hint: `Read schema 5 back before retrying. ${UNDO}`,
    });
  });

  it('keeps the message of an abandoned request and adds the undo', async () => {
    const abandoned = new IndeterminateError('PUT /api/seatmap/5/ was abandoned.');
    const { context } = contextWith(() => Promise.reject(abandoned));

    const error = await failureOf(saveSeatmap(context, 5, SAVED, UNDO));

    expect(error).toMatchObject({
      message: 'PUT /api/seatmap/5/ was abandoned.',
      hint: `Read schema 5 back before retrying. ${UNDO}`,
    });
  });

  it('passes a refused save through as a plain failure', async () => {
    const refused = new ApiError('PUT', '/api/seatmap/5/', 400, 'bad request');
    const { context } = contextWith(() => Promise.reject(refused));

    await expect(saveSeatmap(context, 5, SAVED, UNDO)).rejects.toBe(refused);
  });

  it('reports a failed read-back after the save as unconfirmed', async () => {
    const { context } = contextWith(
      () => Promise.resolve({}),
      () => Promise.reject(new ApiError('GET', '/api/seatmap/5/', 500, '')),
    );

    const error = await failureOf(saveSeatmap(context, 5, SAVED, UNDO));

    expect(error).toBeInstanceOf(IndeterminateError);
    expect(error).toMatchObject({
      message:
        'Saved schema 5, but reading it back failed: GET /api/seatmap/5/ failed with HTTP 500',
      hint: `Check the schema before retrying. ${UNDO}`,
    });
  });
});
