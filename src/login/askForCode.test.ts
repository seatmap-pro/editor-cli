import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { RefusedError } from '../cli/errors.js';
import { askForCode } from './askForCode.js';

const CTRL_C = '\u0003';
const CTRL_D = '\u0004';

function terminal(): { input: PassThrough; output: PassThrough } {
  return { input: new PassThrough(), output: Object.assign(new PassThrough(), { isTTY: true }) };
}

describe('askForCode', () => {
  it('reads one line without the spaces around it', async () => {
    const streams = terminal();
    const asked = askForCode(new AbortController().signal, streams);
    streams.input.write('  pasted-code \n');

    await expect(asked).resolves.toBe('pasted-code');
    expect(String(streams.output.read())).toContain('Code: ');
    expect(streams.input.isPaused()).toBe(true);
  });

  it.each([
    ['Ctrl-C', CTRL_C],
    ['Ctrl-D', CTRL_D],
  ])('ends the command on %s', async (_, key) => {
    const streams = terminal();
    const asked = askForCode(new AbortController().signal, streams);
    streams.input.write(key);

    await expect(asked).rejects.toThrow(new RefusedError('Aborted by user.'));
  });

  it('ends the command when the input ends', async () => {
    const streams = terminal();
    const asked = askForCode(new AbortController().signal, streams);
    streams.input.end();

    await expect(asked).rejects.toThrow(new RefusedError('Aborted by user.'));
  });

  it('stops asking and lets go of the terminal once the sign-in is over', async () => {
    const streams = terminal();
    const over = new AbortController();
    const asked = askForCode(over.signal, streams);
    over.abort();

    await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
    expect(streams.input.isPaused()).toBe(true);
  });
});
