export interface OutputOptions {
  json: boolean;
  verbose: boolean;
}

const state: OutputOptions = { json: false, verbose: false };

export function configureOutput(options: Partial<OutputOptions>): void {
  if (options.json !== undefined) state.json = options.json;
  if (options.verbose !== undefined) state.verbose = options.verbose;
}

export function isJsonMode(): boolean {
  return state.json;
}

const useColor = (): boolean =>
  process.stdout.isTTY === true && process.env.NO_COLOR === undefined && !state.json;

const ESC = '\u001b';

const RESET = '0';
const STYLES = { bold: '1', dim: '2', red: '31', green: '32', yellow: '33' };
const OWN_STYLE = `${ESC}\\[(?:${[RESET, ...Object.values(STYLES)].join('|')})m`;
const CONTROL_CHARACTER = /[^\P{Cc}\n\t]/gu;
const CONTROL_CHARACTER_OUTSIDE_STYLES = new RegExp(`(?!${OWN_STYLE})[^\\P{Cc}\\n\\t]`, 'gu');

export const printable = (text: string): string =>
  text.replace(useColor() ? CONTROL_CHARACTER_OUTSIDE_STYLES : CONTROL_CHARACTER, '');
const inOneLine = (text: string): string => text.replace(/\p{Cc}+/gu, ' ');
export const quoted = (name: string): string => `"${inOneLine(name)}"`;

const paint = (code: string, text: string): string =>
  useColor() ? `${ESC}[${code}m${text}${ESC}[${RESET}m` : text;

export const bold = (text: string): string => paint(STYLES.bold, text);
export const dim = (text: string): string => paint(STYLES.dim, text);
export const red = (text: string): string => paint(STYLES.red, text);
export const green = (text: string): string => paint(STYLES.green, text);
export const yellow = (text: string): string => paint(STYLES.yellow, text);

export function info(message: string): void {
  if (state.json) return;
  process.stdout.write(`${printable(message)}\n`);
}

export function detail(message: string): void {
  if (state.json || !state.verbose) return;
  process.stderr.write(`${dim(printable(message))}\n`);
}

export function notice(message: string): void {
  process.stderr.write(`${printable(message)}\n`);
}

export function warn(message: string): void {
  process.stderr.write(`${yellow('warning')} ${printable(message)}\n`);
}

export function fail(message: string, hint?: string): void {
  process.stderr.write(`${red('error')} ${printable(message)}\n`);
  if (hint) process.stderr.write(`${dim(printable(hint))}\n`);
}

export function success(message: string): void {
  if (state.json) return;
  process.stdout.write(`${green('ok')} ${printable(message)}\n`);
}

export function emitJson(value: unknown): void {
  const json = JSON.stringify(value, null, 2).replace(
    /[\u007f-\u009f]/g,
    (character) => `\\u00${character.charCodeAt(0).toString(16)}`,
  );
  process.stdout.write(`${json}\n`);
}

export interface Column<T> {
  header: string;
  value: (row: T) => string;
}

export function table<T>(rows: readonly T[], columns: readonly Column<T>[]): void {
  if (rows.length === 0) {
    info(dim('(none)'));
    return;
  }

  const cells = rows.map((row) => columns.map((column) => inOneLine(column.value(row))));
  const widths = columns.map((column, index) =>
    Math.max(column.header.length, ...cells.map((row) => (row[index] ?? '').length)),
  );

  const line = (values: readonly string[]): string =>
    values
      .map((value, index) => value.padEnd(index === values.length - 1 ? 0 : (widths[index] ?? 0)))
      .join('  ')
      .trimEnd();

  info(bold(line(columns.map((column) => column.header))));
  for (const row of cells) info(line(row));
}

export function output<T>(rows: readonly T[], columns: readonly Column<T>[]): void {
  if (state.json) {
    emitJson(rows);
    return;
  }
  table(rows, columns);
}
