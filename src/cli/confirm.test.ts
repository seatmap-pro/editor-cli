import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { confirm } from './confirm.js';

const asked = vi.hoisted((): string[] => []);
const realIsTTY = process.stdin.isTTY;

vi.mock('node:readline/promises', () => ({
  createInterface: () => ({
    question: async (text: string) => {
      asked.push(text);
      return 'yes';
    },
    close: () => {},
  }),
}));

beforeEach(() => {
  asked.length = 0;
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
});

afterEach(() => {
  Object.defineProperty(process.stdin, 'isTTY', { value: realIsTTY, configurable: true });
});

describe('confirm', () => {
  it.each([undefined, 'yes'])(
    'asks without control characters and keeps the lines, expected: %s',
    async (expected) => {
      await confirm({
        question: 'Delete?\n  42 "Main\u001b[2K\r hall\u009b1A"',
        assumeYes: false,
        expected,
      });

      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatch(/^Delete\?\n {2}42 "Main\[2K hall1A"/);
    },
  );
});
