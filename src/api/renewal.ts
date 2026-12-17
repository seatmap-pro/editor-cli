export interface RenewedSession {
  token: string;
  refreshToken: string | undefined;
}

export interface FailedRenewal {
  result: 'refused' | 'unavailable';
  reason: string;
}

export type RenewalAnswer = { result: 'renewed'; session: RenewedSession } | FailedRenewal;

const LONGEST_QUOTE = 200;
const TRY_LATER_STATUSES = new Set([408, 425, 429]);

function jsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function textField(answer: Record<string, unknown> | undefined, name: string): string | undefined {
  const value = answer?.[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function quote(status: number, text: string): string {
  return `HTTP ${status} ${text.replace(/\s+/g, ' ').trim().slice(0, LONGEST_QUOTE)}`.trim();
}

export function readRenewal(status: number, text: string): RenewalAnswer {
  if (status >= 500 || TRY_LATER_STATUSES.has(status)) {
    return { result: 'unavailable', reason: quote(status, text) };
  }

  const answer = jsonObject(text);
  if (answer === undefined && status !== 401) {
    return { result: 'unavailable', reason: `HTTP ${status} with an answer that is not JSON` };
  }

  const token = textField(answer, 'token');
  if (token !== undefined && status < 300) {
    return {
      result: 'renewed',
      session: { token, refreshToken: textField(answer, 'refreshToken') },
    };
  }
  return { result: 'refused', reason: textField(answer, 'error') ?? `HTTP ${status}` };
}
