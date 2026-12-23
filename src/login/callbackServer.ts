import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resultPage } from './resultPage.js';
import type { SignInResult } from './resultPage.js';

const LOOPBACK = '127.0.0.1';
const CALLBACK_PATH = '/callback';

export interface SignInCallback {
  code: string | undefined;
  answer(result: SignInResult): Promise<void>;
}

export interface CallbackServer {
  port: number;
  received: Promise<SignInCallback>;
  close(): void;
}

function respond(response: ServerResponse, status: number, result: SignInResult): Promise<void> {
  if (response.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    response.on('error', () => undefined);
    response.once('close', resolve);
    response.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      Connection: 'close',
    });
    response.end(resultPage(result));
  });
}

function readCallback(request: IncomingMessage, state: string): { code?: string } | undefined {
  const [path, query] = (request.url ?? '').split('?', 2);
  if (request.method !== 'GET' || path !== CALLBACK_PATH) return undefined;
  const parameters = new URLSearchParams(query);
  if (parameters.get('state') !== state) return undefined;
  const code = parameters.get('code');
  if (code) return { code };
  return parameters.get('error') ? {} : undefined;
}

export async function startCallbackServer(state: string): Promise<CallbackServer> {
  let receive: (callback: SignInCallback) => void = () => undefined;
  const received = new Promise<SignInCallback>((resolve) => {
    receive = resolve;
  });
  let waiting = true;

  const server = createServer((request, response) => {
    const callback = waiting ? readCallback(request, state) : undefined;
    if (callback === undefined) {
      void respond(response, 404, 'unexpected');
      return;
    }
    waiting = false;
    receive({ code: callback.code, answer: (result) => respond(response, 200, result) });
  });

  server.listen(0, LOOPBACK);
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    received,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
