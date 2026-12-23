import { stderr, stdin } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { RefusedError } from '../cli/errors.js';

export interface Terminal {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
}

export async function askForCode(
  signal: AbortSignal,
  { input, output }: Terminal = { input: stdin, output: stderr },
): Promise<string> {
  const terminal = createInterface({ input, output });
  const left = new Promise<never>((_, reject) => {
    terminal.once('close', () => reject(new RefusedError('Aborted by user.')));
  });
  try {
    return (await Promise.race([terminal.question('Code: ', { signal }), left])).trim();
  } finally {
    terminal.close();
  }
}
