import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configureOutput,
  emitJson,
  fail,
  green,
  info,
  notice,
  success,
  table,
  warn,
} from './output.js';

const CONTROL_CHARACTERS = '\u001b[2K\u001b[1A\r\u009b2J\u0007';

let printed = '';

beforeEach(() => {
  printed = '';
  configureOutput({ json: false, verbose: false });
  const capture = (chunk: unknown): boolean => {
    printed += String(chunk);
    return true;
  };
  vi.spyOn(process.stdout, 'write').mockImplementation(capture);
  vi.spyOn(process.stderr, 'write').mockImplementation(capture);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('output', () => {
  it('prints every row of a table in one line without control characters', () => {
    table(
      [
        { id: `a${CONTROL_CHARACTERS}b`, label: 'Stalls' },
        { id: 'c\nd', label: `Bal${CONTROL_CHARACTERS}cony` },
      ],
      [
        { header: 'ELEMENT', value: (row) => row.id },
        { header: 'LABEL', value: (row) => row.label },
      ],
    );

    expect(printed.split('\n')).toEqual([
      'ELEMENT         LABEL',
      'a [2K [1A 2J b  Stalls',
      'c d             Bal [2K [1A 2J cony',
      '',
    ]);
  });

  it.each([
    ['info', info],
    ['notice', notice],
    ['warn', warn],
    ['success', success],
    ['fail', (message: string) => fail(message, message)],
  ])('%s prints a message without control characters and keeps its lines', (_name, print) => {
    print(`first${CONTROL_CHARACTERS}\n\tsecond`);

    expect(printed).toMatch(/first\[2K\[1A2J\n\tsecond\n/);
    expect(printed.replace(/[\n\t]/g, '')).not.toMatch(/\p{Cc}/u);
  });

  it('writes JSON that holds no control character and reads back as it was', () => {
    const value = { id: `a${CONTROL_CHARACTERS}\u007fb` };

    emitJson(value);

    expect(printed.replaceAll('\n', '')).not.toMatch(/\p{Cc}/u);
    expect(JSON.parse(printed)).toEqual(value);
  });

  it('prints no color code from elsewhere where it prints none of its own', () => {
    info('\u001b[31mred');

    expect(printed).toBe('[31mred\n');
  });

  it('keeps its own colors on a terminal', () => {
    vi.stubEnv('NO_COLOR', undefined);
    const terminal = process.stdout.isTTY;
    process.stdout.isTTY = true;
    try {
      info(`${green('ok')} done`);
    } finally {
      process.stdout.isTTY = terminal;
    }

    expect(printed).toBe('\u001b[32mok\u001b[0m done\n');
  });
});
