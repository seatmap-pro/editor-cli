import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, AuthError } from '../cli/errors.js';
import { ApiClient } from './client.js';

const answer = (status: number, body: object) =>
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));

afterEach(() => vi.unstubAllGlobals());

describe('login', () => {
  it.each([401, 200])(
    'refuses wrong credentials answered with %i as an AuthError',
    async (status) => {
      answer(status, { success: false, error: 'Invalid username or password supplied' });
      const client = new ApiClient({ baseUrl: 'https://editor.example.com' });

      const refusal = client.login('user@example.com', 'wrong');

      await expect(refusal).rejects.toBeInstanceOf(AuthError);
      await expect(refusal).rejects.toThrow('Invalid username or password supplied');
    },
  );

  it('reports a server failure as an ApiError', async () => {
    answer(500, { error: 'Internal Server Error' });
    const client = new ApiClient({ baseUrl: 'https://editor.example.com' });

    await expect(client.login('user@example.com', 'secret')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('session refresh', () => {
  it('names the reason a 401 refusal gives', async () => {
    const refused = { success: false, error: 'Invalid refresh token' };
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('', { status: 401 }))
        .mockResolvedValueOnce(new Response(JSON.stringify(refused), { status: 401 })),
    );
    const client = new ApiClient({
      baseUrl: 'https://editor.example.com',
      token: 'expired-token',
      refreshToken: 'refused-refresh-token',
      persistTokens: false,
    });

    await expect(client.getJson('/api/venues/')).rejects.toThrow(
      'Authentication rejected by https://editor.example.com: Invalid refresh token',
    );
  });
});
