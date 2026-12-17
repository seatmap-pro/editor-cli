import { jsonObject, quoteAnswer, textField } from './answer.js';

export interface RenewedSession {
  token: string;
  refreshToken: string | undefined;
}

export interface FailedRenewal {
  result: 'refused' | 'unavailable';
  reason: string;
  hint?: string;
}

export type RenewalAnswer = { result: 'renewed'; session: RenewedSession } | FailedRenewal;

const TRY_LATER_STATUSES = new Set([408, 425, 429]);

export function readRenewal(status: number, text: string): RenewalAnswer {
  if (status >= 500 || TRY_LATER_STATUSES.has(status)) {
    return { result: 'unavailable', reason: quoteAnswer(status, text) };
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
  const reason = textField(answer, 'error') ?? textField(answer, 'message') ?? `HTTP ${status}`;
  return { result: 'refused', reason };
}
