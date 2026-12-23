import {
  ApiError,
  AuthError,
  CliError,
  EXIT_FAILURE,
  IndeterminateError,
  RenewalError,
} from '../cli/errors.js';
import { detail } from '../cli/output.js';
import { getProfile, normalizeBaseUrl, updateProfile } from '../config/profiles.js';
import type { PersonalTokenDetails, Profile, StoredPersonalToken } from '../config/profiles.js';
import { failureReason, jsonObject, refusedRedirect, textField, withoutSecrets } from './answer.js';
import {
  BROWSER_SIGN_IN_PATH,
  SIGN_IN_PAGE,
  offersBrowser,
  readBrowserSession,
  refusesCode,
} from './browserSignIn.js';
import {
  PERSONAL_TOKENS_PATH,
  heldPersonalToken,
  readIssuedToken,
  refreshTokenExpiry,
} from './personalToken.js';
import { readRenewal } from './renewal.js';
import type { FailedRenewal, RenewalAnswer, RenewedSession } from './renewal.js';
import type { LoginResponse, PersonalTokenDTO } from './types.js';
import { withNamedUserFields } from './user.js';

const SESSION_TIMEOUT_MS = 15_000;
const SENDABLE_TOKEN = /^[\x21-\x7e]+$/;
const REDIRECT_HINT = 'If that is the address of your editor, sign in to it with --url.';

function describeFetchFailure(error: unknown, timeoutMs?: number): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === 'TimeoutError' && timeoutMs !== undefined) {
    return `no answer within ${timeoutMs / 1000} seconds`;
  }
  const cause = (error as { cause?: unknown }).cause;
  return cause instanceof Error && cause.message.length > 0 ? cause.message : error.message;
}

export type QueryValue = string | number | boolean | undefined;

async function requestWithoutHeaderTimeout(
  url: string,
  method: string,
  headers: Record<string, string>,
  body: string | undefined,
): Promise<Response> {
  const { request: httpRequest } = await import('node:http');
  const { request: httpsRequest } = await import('node:https');
  const target = new URL(url);
  const send = target.protocol === 'http:' ? httpRequest : httpsRequest;

  return new Promise<Response>((resolve, reject) => {
    const outgoing = send(target, { method, headers }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.on('end', () => {
        const status = incoming.statusCode ?? 500;
        const text = Buffer.concat(chunks).toString('utf8');
        const bodiless = status === 204 || status === 205 || status === 304;
        resolve(new Response(bodiless ? null : text, { status }));
      });
      incoming.on('error', reject);
    });

    outgoing.setTimeout(LONG_RUNNING_IDLE_TIMEOUT_MS, () => {
      const seconds = Math.round(LONG_RUNNING_IDLE_TIMEOUT_MS / 1000);
      outgoing.destroy(
        new IndeterminateError(
          `${method} ${target.pathname} sent no data for ${seconds}s and was abandoned. ` +
            'The server may still have applied it.',
        ),
      );
    });
    outgoing.on('error', reject);
    if (body !== undefined) outgoing.write(body);
    outgoing.end();
  });
}

export interface RequestOptions {
  query?: Record<string, QueryValue>;
  body?: unknown;
  form?: FormData;
  withOrg?: boolean;
  anonymous?: boolean;
  accept?: string;
  longRunning?: boolean;
  timeoutMs?: number;
  refuseRedirect?: boolean;
}

const LONG_RUNNING_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

export type RefreshResult = RenewalAnswer['result'];

export interface ApiClientOptions {
  baseUrl: string;
  token?: string;
  refreshToken?: string;
  orgId?: number;
  profileName?: string;
  persistTokens?: boolean;
  signInHint?: string;
  sessionTimeoutMs?: number;
}

export class ApiClient {
  readonly baseUrl: string;
  readonly orgId: number | undefined;

  private token: string | undefined;
  private refreshToken: string | undefined;
  private refreshFailure: FailedRenewal | undefined;
  private refreshing: Promise<RefreshResult> | undefined;
  private readonly profileName: string | undefined;
  private readonly persistTokens: boolean;
  private readonly signInHint: string | undefined;
  private readonly sessionTimeoutMs: number;

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.refreshToken = options.refreshToken;
    this.orgId = options.orgId;
    this.profileName = options.profileName;
    this.persistTokens = options.persistTokens ?? true;
    this.signInHint = options.signInHint;
    this.sessionTimeoutMs = options.sessionTimeoutMs ?? SESSION_TIMEOUT_MS;
  }

  hasSession(): boolean {
    if (!this.token) this.adoptStoredSession();
    return Boolean(this.token);
  }

  requireAuth(): void {
    if (!this.hasSession()) {
      throw new AuthError(`Not authenticated against ${this.baseUrl}.`, this.signInHint);
    }
  }

  private storedSession(): Profile | undefined {
    if (!this.profileName) return undefined;
    const stored = getProfile(this.profileName);
    if (!stored || normalizeBaseUrl(stored.baseUrl) !== this.baseUrl) return undefined;
    return stored;
  }

  private adoptStoredSession(): void {
    const stored = this.storedSession();
    if (!stored?.token) return;
    this.token = stored.token;
    this.refreshToken = stored.refreshToken;
  }

  private refreshCandidates(): string[] {
    const stored = this.storedSession();
    const known = [this.refreshToken, stored?.refreshToken].filter(
      (token): token is string => typeof token === 'string' && token.length > 0,
    );
    const expiry = (token: string): number => refreshTokenExpiry(token, stored) ?? 0;
    return [...new Set(known)].sort((first, second) => expiry(second) - expiry(first));
  }

  freshestRefreshToken(): string | undefined {
    return this.refreshCandidates()[0];
  }

  sessionExpiresAt(): number | undefined {
    const refreshToken = this.freshestRefreshToken();
    return refreshToken === undefined
      ? undefined
      : refreshTokenExpiry(refreshToken, this.storedSession());
  }

  personalToken(): PersonalTokenDetails | undefined {
    return heldPersonalToken(this.freshestRefreshToken(), this.storedSession());
  }

  private buildUrl(path: string, options: RequestOptions): string {
    const url = new URL(`${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`);
    const query = { ...(options.query ?? {}) };
    if (options.withOrg !== false && this.orgId !== undefined && query['orgId'] === undefined) {
      query['orgId'] = this.orgId;
    }
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue;
      url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  private headers(options: RequestOptions): Record<string, string> {
    const headers: Record<string, string> = { Accept: options.accept ?? 'application/json' };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (!options.anonymous && this.token) headers['Authorization'] = this.bearer(this.token);
    return headers;
  }

  private bearer(token: string): string {
    if (SENDABLE_TOKEN.test(token)) return `Bearer ${token}`;
    throw new AuthError(
      `The token for ${this.baseUrl} holds a space, a line break or another character that a token cannot have.`,
      this.signInHint,
    );
  }

  private async exchangeRefreshToken(refreshToken: string): Promise<RenewalAnswer> {
    const url = `${this.baseUrl}/api/auth/refresh`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ refreshToken }),
        signal: AbortSignal.timeout(this.sessionTimeoutMs),
        redirect: 'manual',
      });
      const redirectedTo = await refusedRedirect(response, url);
      if (redirectedTo !== undefined) {
        return {
          result: 'unavailable',
          reason: `it redirects to ${redirectedTo}`,
          hint: REDIRECT_HINT,
        };
      }
      const text = await response.text();
      const answer = readRenewal(response.status, text);
      return answer.result === 'renewed'
        ? answer
        : readRenewal(response.status, withoutSecrets(text, [refreshToken]));
    } catch (error) {
      return {
        result: 'unavailable',
        reason: describeFetchFailure(error, this.sessionTimeoutMs),
      };
    }
  }

  private async attemptRefresh(): Promise<RefreshResult> {
    const storedBefore = this.storedSession()?.refreshToken;
    const candidates = this.refreshCandidates();
    if (candidates.length > 0) detail('Renewing the session');

    let failure: FailedRenewal | undefined;
    for (const candidate of candidates) {
      const answer = await this.exchangeRefreshToken(candidate);
      if (answer.result === 'renewed') {
        this.acceptSession(answer.session, candidate, storedBefore);
        return 'renewed';
      }
      if (failure === undefined || answer.result === 'unavailable') failure = answer;
    }
    this.refreshFailure = failure;
    return failure?.result ?? 'refused';
  }

  private acceptSession(
    session: RenewedSession,
    usedRefreshToken: string,
    storedBefore: string | undefined,
  ): void {
    this.refreshFailure = undefined;
    this.token = session.token;
    this.refreshToken = session.refreshToken ?? usedRefreshToken;

    const stored = this.storedSession();
    if (stored === undefined || stored.refreshToken !== storedBefore) return;
    if (stored.personalToken !== undefined && storedBefore !== usedRefreshToken) return;
    if (this.persistTokens && this.profileName) {
      updateProfile(this.profileName, {
        token: this.token,
        refreshToken: this.refreshToken,
      });
    }
  }

  refreshSession(): Promise<RefreshResult> {
    this.refreshing ??= this.attemptRefresh().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private renewalFailure(result: FailedRenewal['result']): CliError {
    const failure = this.refreshFailure;
    const reason = failure === undefined ? '.' : `: ${failure.reason}`;
    return result === 'refused'
      ? new AuthError(`Authentication rejected by ${this.baseUrl}${reason}`, this.signInHint)
      : new RenewalError(
          `Could not renew the session with ${this.baseUrl}${reason}`,
          failure?.hint,
        );
  }

  private unreachable(error: unknown, timeoutMs?: number): CliError {
    return new CliError(
      `Cannot reach ${this.baseUrl}: ${describeFetchFailure(error, timeoutMs)}`,
      EXIT_FAILURE,
      'Check --url, your network, and whether the editor service is running.',
    );
  }

  private async send(
    method: string,
    path: string,
    options: RequestOptions,
    allowRefresh: boolean,
  ): Promise<Response> {
    const url = this.buildUrl(path, options);
    detail(`${method} ${url}`);

    const { form, timeoutMs, refuseRedirect } = options;
    const headers = this.headers(options);
    const json = options.body === undefined ? undefined : JSON.stringify(options.body);
    const signal = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
    const sentWith = this.token;

    let response: Response;
    try {
      response = options.longRunning
        ? await requestWithoutHeaderTimeout(url, method, headers, json)
        : await fetch(url, {
            method,
            headers,
            body: form ?? json,
            signal,
            redirect: refuseRedirect ? 'manual' : 'follow',
          });
    } catch (error) {
      if (error instanceof IndeterminateError) throw error;
      throw this.unreachable(error, timeoutMs);
    }

    const redirectedTo = refuseRedirect ? await refusedRedirect(response, url) : undefined;
    if (redirectedTo !== undefined) {
      throw new CliError(
        `${this.baseUrl} redirects to ${redirectedTo}. Passwords and tokens are not sent on to another address.`,
        EXIT_FAILURE,
        REDIRECT_HINT,
      );
    }

    if (response.status === 401 && allowRefresh && !options.anonymous) {
      const renewal = this.token === sentWith ? await this.refreshSession() : 'renewed';
      if (renewal === 'renewed') return this.send(method, path, options, false);
      throw this.renewalFailure(renewal);
    }

    return response;
  }

  private async request(
    method: string,
    path: string,
    options: RequestOptions,
    allowRefresh = true,
  ): Promise<Response> {
    const response = await this.send(method, path, options, allowRefresh);
    if (!response.ok) throw await this.apiError(method, path, response);
    return response;
  }

  private async apiError(
    method: string,
    path: string,
    response: Response,
    ...secrets: string[]
  ): Promise<ApiError> {
    const body = await response.text().catch(() => '');
    const clean = withoutSecrets(body, [this.token, this.refreshToken, ...secrets]);
    return new ApiError(method, path, response.status, clean);
  }

  async getJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.request('GET', path, options);
    return (await response.json()) as T;
  }

  async getText(path: string, options: RequestOptions = {}): Promise<string> {
    const response = await this.request('GET', path, options);
    return response.text();
  }

  async getBytes(path: string, options: RequestOptions = {}): Promise<Uint8Array> {
    const response = await this.request('GET', path, options);
    return new Uint8Array(await response.arrayBuffer());
  }

  async postForm<T>(path: string, form: FormData, options: RequestOptions = {}): Promise<T> {
    if (options.longRunning) {
      throw new CliError(
        'postForm cannot honour longRunning; multipart uploads go through fetch',
        EXIT_FAILURE,
      );
    }

    const accept = options.accept ?? '*/*';
    const response = await this.request('POST', path, { ...options, accept, form });
    const text = await response.text();
    return (text.length > 0 ? JSON.parse(text) : undefined) as T;
  }

  async postJson<T>(path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
    const response = await this.request('POST', path, { ...options, body });
    const text = await response.text();
    return (text.length > 0 ? JSON.parse(text) : undefined) as T;
  }

  async putJson<T>(path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
    const response = await this.request('PUT', path, { ...options, body });
    const text = await response.text();
    return (text.length > 0 ? JSON.parse(text) : undefined) as T;
  }

  async delete(path: string, options: RequestOptions = {}): Promise<void> {
    await this.request('DELETE', path, options);
  }

  async login(username: string, password: string): Promise<LoginResponse> {
    const response = await this.send(
      'POST',
      '/api/auth/login',
      { body: { username, password }, anonymous: true, withOrg: false, refuseRedirect: true },
      false,
    );
    if (!response.ok && response.status !== 401 && response.status !== 403) {
      throw await this.apiError('POST', '/api/auth/login', response, password);
    }
    const body = await response.text();
    const answer = jsonObject(body);
    if (response.status === 403 && answer?.success !== false) {
      throw new ApiError('POST', '/api/auth/login', 403, withoutSecrets(body, [password]));
    }
    if (answer === undefined) {
      throw new CliError(
        `${this.baseUrl} answered the sign-in with HTTP ${response.status} and something other than JSON`,
        EXIT_FAILURE,
        'Check that --url is the address of an editor.',
      );
    }
    const payload = answer as Record<string, unknown> & LoginResponse;
    if (!payload.success || !payload.token) {
      const reason = textField(payload, 'error') ?? 'Login failed.';
      throw new AuthError(
        withoutSecrets(reason, [password]),
        response.status === 403
          ? 'Ask an administrator of the organization to switch sign-in on again.'
          : 'Check the email and password.',
      );
    }
    this.token = payload.token;
    this.refreshToken = payload.refreshToken;
    return withNamedUserFields(payload);
  }

  private async sendWithoutSession(
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<{ status: number; ok: boolean; body: string }> {
    const timeoutMs = this.sessionTimeoutMs;
    const response = await this.send(
      method,
      path,
      { ...options, anonymous: true, withOrg: false, timeoutMs },
      false,
    );
    try {
      return { status: response.status, ok: response.ok, body: await response.text() };
    } catch (error) {
      throw this.unreachable(error, timeoutMs);
    }
  }

  async offersBrowserSignIn(): Promise<boolean> {
    const offer = await this.sendWithoutSession('GET', BROWSER_SIGN_IN_PATH, {
      refuseRedirect: true,
    });
    if (offer.status === 404) return false;
    if (!offer.ok) throw new ApiError('GET', BROWSER_SIGN_IN_PATH, offer.status, offer.body);
    if (!offersBrowser(offer.body)) return false;
    const page = await this.sendWithoutSession('GET', SIGN_IN_PAGE, { accept: 'text/html' });
    return page.status !== 404;
  }

  async completeBrowserSignIn(code: string, codeVerifier: string): Promise<LoginResponse> {
    const path = `${BROWSER_SIGN_IN_PATH}/session`;
    const answer = await this.sendWithoutSession('POST', path, {
      body: { code, codeVerifier },
      refuseRedirect: true,
    });
    if (refusesCode(answer.status, answer.body)) {
      throw new AuthError(
        'The sign-in code is not valid or has expired.',
        'Run the command again for a new link.',
      );
    }
    if (!answer.ok) {
      const clean = withoutSecrets(answer.body, [code, codeVerifier]);
      throw new ApiError('POST', path, answer.status, clean);
    }
    const session = readBrowserSession(answer.body);
    if (session === undefined) {
      throw new CliError(`${this.baseUrl} answered with something other than a session`);
    }
    this.token = session.token;
    this.refreshToken = session.refreshToken;
    return withNamedUserFields(session);
  }

  async signInWithPersonalToken(
    name: string,
    expiresInDays: number | undefined,
  ): Promise<StoredPersonalToken> {
    const response = await this.request(
      'POST',
      PERSONAL_TOKENS_PATH,
      { ...this.tokenRequestOptions(), body: { name, expiresInDays } },
      false,
    );

    const issued = readIssuedToken(await response.text());
    if (issued === undefined) {
      throw new CliError(`${this.baseUrl} answered with something other than a token`);
    }
    const answer = await this.exchangeRefreshToken(issued.secret);
    if (answer.result === 'refused') {
      const refusal = `${this.baseUrl} refused the token it had just issued: ${answer.reason}`;
      const failure = await this.revoke(issued.id, false).then(() => undefined, failureReason);
      throw failure === undefined
        ? new AuthError(refusal)
        : new CliError(`${refusal}\nRevoking it failed as well: ${failure}`);
    }
    if (answer.result === 'renewed') this.token = answer.session.token;
    this.refreshToken = issued.secret;
    return issued;
  }

  async currentUser(): Promise<LoginResponse> {
    return withNamedUserFields(
      await this.getJson<LoginResponse>('/api/auth/user/', {
        withOrg: false,
        timeoutMs: this.sessionTimeoutMs,
      }),
    );
  }

  async logout(): Promise<void> {
    if (!this.refreshToken) return;
    const response = await this.request('POST', '/api/auth/logout', {
      body: { refreshToken: this.refreshToken },
      anonymous: true,
      withOrg: false,
      timeoutMs: this.sessionTimeoutMs,
      refuseRedirect: true,
    });
    if (jsonObject(await response.text()) === undefined) {
      throw new CliError(`${this.baseUrl} answered the sign-out with something other than JSON`);
    }
  }

  private tokenRequestOptions(): RequestOptions {
    return { withOrg: false, timeoutMs: this.sessionTimeoutMs, refuseRedirect: true };
  }

  private async revoke(id: number, allowRefresh: boolean): Promise<void> {
    const path = `${PERSONAL_TOKENS_PATH}/${id}`;
    const { status } = await this.request('DELETE', path, this.tokenRequestOptions(), allowRefresh);
    if (status !== 204) {
      throw new CliError(`DELETE ${path} was answered with HTTP ${status}, not as a revocation`);
    }
  }

  revokePersonalToken(id: number): Promise<void> {
    return this.revoke(id, true);
  }

  activePersonalTokens(): Promise<PersonalTokenDTO[]> {
    return this.getJson<PersonalTokenDTO[]>(PERSONAL_TOKENS_PATH, this.tokenRequestOptions());
  }

  get accessToken(): string | undefined {
    return this.token;
  }

  get sessionRefreshToken(): string | undefined {
    return this.refreshToken;
  }
}
