import { ApiError, describeError } from '../cli/errors.js';

const LONGEST_QUOTE = 200;

export function jsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function textField(
  answer: Record<string, unknown> | undefined,
  name: string,
): string | undefined {
  const value = answer?.[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function quoteAnswer(status: number, text: string): string {
  return `HTTP ${status} ${text.replace(/\s+/g, ' ').trim().slice(0, LONGEST_QUOTE)}`.trim();
}

function redirectTarget(response: Response, url: string): string | undefined {
  if (response.status < 300 || response.status > 399) return undefined;
  const location = response.headers.get('location');
  if (location === null || !URL.canParse(location, url)) return 'another address';
  const { origin, pathname } = new URL(location, url);
  return origin === new URL(url).origin ? `${origin}${pathname}` : origin;
}

export async function refusedRedirect(
  response: Response,
  url: string,
): Promise<string | undefined> {
  const target = redirectTarget(response, url);
  if (target !== undefined) await response.body?.cancel().catch(() => undefined);
  return target;
}

function escaped(text: string): string {
  return JSON.stringify(text).slice(1, -1);
}

export function withoutSecrets(text: string, secrets: ReadonlyArray<string | undefined>): string {
  return secrets
    .flatMap((secret) => (secret ? [escaped(escaped(secret)), escaped(secret), secret] : []))
    .reduce((clean, secret) => clean.replaceAll(secret, '[removed]'), text);
}

export function failureReason(error: unknown): string {
  if (!(error instanceof ApiError)) return describeError(error);
  const answer = jsonObject(error.body);
  return (
    textField(answer, 'message') ??
    textField(answer, 'detail') ??
    textField(answer, 'error') ??
    quoteAnswer(error.status, error.body)
  );
}
