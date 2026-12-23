import { jsonObject, textField } from './answer.js';
import type { LoginResponse } from './types.js';

export const BROWSER_SIGN_IN_PATH = '/api/auth/cli';
export const SIGN_IN_PAGE = '/app/cli/sign-in';

export function offersBrowser(text: string): boolean {
  return jsonObject(text)?.['browser'] === true;
}

export function refusesCode(status: number, text: string): boolean {
  const answer = jsonObject(text);
  if (status === 403) return answer?.['success'] === false;
  return status === 400 && answer !== undefined;
}

export function readBrowserSession(text: string): LoginResponse | undefined {
  const answer = jsonObject(text);
  const signedIn = answer?.['success'] === true && textField(answer, 'token') !== undefined;
  return signedIn ? (answer as unknown as LoginResponse) : undefined;
}
