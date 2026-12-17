import type { ResolvedTarget } from '../config/profiles.js';
import { overrideHint } from '../config/signIn.js';
import { ApiClient } from './client.js';

export function clientFor(target: ResolvedTarget): ApiClient {
  return new ApiClient({
    baseUrl: target.baseUrl,
    token: target.token,
    refreshToken: target.refreshToken,
    orgId: target.orgId,
    profileName: target.override === 'token' ? undefined : target.profileName,
    signInHint: overrideHint(target),
  });
}
