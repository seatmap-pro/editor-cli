import { once } from 'node:events';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { startCallbackServer } from './callbackServer.js';
import type { CallbackServer } from './callbackServer.js';

const STATE = 'state-of-this-sign-in';
const outward = Object.values(networkInterfaces())
  .flatMap((addresses) => addresses ?? [])
  .filter(({ family, internal }) => family === 'IPv4' && !internal);

let server: CallbackServer;

async function start(): Promise<(path: string, init?: RequestInit) => Promise<Response>> {
  server = await startCallbackServer(STATE);
  return (path, init) => fetch(`http://127.0.0.1:${server.port}${path}`, init);
}

function rawRequest(text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(server.port, '127.0.0.1', () => socket.write(text));
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.on('error', reject);
  });
}

afterEach(() => server.close());

describe('startCallbackServer', () => {
  it('hands over the code and answers the browser when the sign-in is done', async () => {
    const visit = await start();
    const page = visit(`/callback?code=one-time&state=${STATE}`);

    const callback = await server.received;
    expect(callback.code).toBe('one-time');
    await callback.answer('signed-in');

    const response = await page;
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    const html = await response.text();
    expect(html).toContain('<h1>Signed in</h1>');
    expect(html).toContain('The command that started it shows the result.');
    expect(html).toContain("history.replaceState(null, '', '/')");
    expect(html).not.toContain('one-time');
  });

  it('reports a cancelled sign-in', async () => {
    const visit = await start();
    const page = visit(`/callback?error=access_denied&state=${STATE}`);

    const callback = await server.received;
    expect(callback.code).toBeUndefined();
    await callback.answer('cancelled');

    expect(await (await page).text()).toContain('<h1>Sign-in cancelled</h1>');
  });

  it.each([
    ['another state', '/callback?code=one-time&state=other', 'GET'],
    ['no state', '/callback?code=one-time', 'GET'],
    ['neither a code nor an error', `/callback?state=${STATE}`, 'GET'],
    ['an empty code', `/callback?code=&state=${STATE}`, 'GET'],
    ['another path', `/other?code=one-time&state=${STATE}`, 'GET'],
    ['another method', `/callback?code=one-time&state=${STATE}`, 'POST'],
  ])('keeps waiting after a request with %s', async (_, path, method) => {
    const visit = await start();

    const stray = await visit(path, { method });
    expect(stray.status).toBe(404);
    expect(await stray.text()).toContain('Nothing to sign in to');

    void visit(`/callback?code=the-real-one&state=${STATE}`).catch(() => undefined);
    expect((await server.received).code).toBe('the-real-one');
  });

  it('keeps waiting after a request it cannot read', async () => {
    const visit = await start();

    await rawRequest('GET // HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
    await rawRequest('nonsense\r\n\r\n');

    void visit(`/callback?code=the-real-one&state=${STATE}`).catch(() => undefined);
    expect((await server.received).code).toBe('the-real-one');
  });

  it('takes one callback only', async () => {
    const visit = await start();
    const first = visit(`/callback?code=first&state=${STATE}`);
    const callback = await server.received;

    expect((await visit(`/callback?code=second&state=${STATE}`)).status).toBe(404);

    await callback.answer('signed-in');
    expect((await first).status).toBe(200);
    expect((await server.received).code).toBe('first');
  });

  it('survives a browser that left before the answer', async () => {
    const visit = await start();
    const leaving = new AbortController();
    const page = visit(`/callback?code=one-time&state=${STATE}`, { signal: leaving.signal });
    const callback = await server.received;

    leaving.abort();
    await expect(page).rejects.toThrow();

    await expect(callback.answer('signed-in')).resolves.toBeUndefined();
  });

  it.skipIf(outward.length === 0)('cannot be reached through the network', async () => {
    const visit = await start();

    for (const { address } of outward) {
      await expect(fetch(`http://${address}:${server.port}/callback`)).rejects.toThrow();
    }
    expect((await visit('/callback')).status).toBe(404);
  });

  it('stops when closed', async () => {
    const visit = await start();
    expect(server.port).toBeGreaterThanOrEqual(1024);

    server.close();

    await expect(visit('/callback')).rejects.toThrow();
  });

  it('lets go of a connection the browser opened ahead and never used', async () => {
    const visit = await start();
    const unused = connect(server.port, '127.0.0.1');
    unused.on('error', () => undefined);
    const released = once(unused, 'close');
    await once(unused, 'connect');
    await visit('/callback');

    server.close();

    await released;
  });
});
