import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { orgsCommand } from './orgs.js';

interface CreateRequest {
  url: string;
  body: {
    name: string;
    user: { email: string; firstName: string; lastName: string; password: string };
  };
}

let dir: string;
let requests: CreateRequest[];
let stdout: string[];

function answerWith(created: Record<string, unknown>): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body?: string }) => {
      requests.push({ url, body: JSON.parse(init.body ?? '{}') as CreateRequest['body'] });
      return new Response(JSON.stringify(created), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
}

async function createOrg(...args: string[]): Promise<void> {
  await orgsCommand(['create', '--name', 'Example Org', '--email', 'boss@example.com', ...args]);
}

function printed(): string {
  return stdout.join('');
}

function sentPassword(): string {
  const request = requests[0];
  if (!request) throw new Error('no request was sent');
  return request.body.user.password;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seatmap-cli-orgs-'));
  process.env.SEATMAP_CLI_CONFIG = join(dir, 'cli.json');
  process.env.SEATMAP_API_URL = 'https://editor.example.com';
  process.env.SEATMAP_TOKEN = 'test-token';
  delete process.env.SEATMAP_PROFILE;
  delete process.env.SEATMAP_CLI_PRODUCTION_HOSTS;
  requests = [];
  stdout = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.SEATMAP_CLI_CONFIG;
  delete process.env.SEATMAP_API_URL;
  delete process.env.SEATMAP_TOKEN;
  rmSync(dir, { recursive: true, force: true });
});

describe('orgs create', () => {
  describe('for a new admin account', () => {
    it('prints the generated password it sent', async () => {
      answerWith({ id: 5, name: 'Example Org', existingAccount: false });

      await createOrg();

      expect(requests[0]?.url).toBe('https://editor.example.com/api/admin/organizations/');
      expect(sentPassword().length).toBeGreaterThanOrEqual(6);
      expect(printed()).toContain(`Generated password for boss@example.com: ${sentPassword()}`);
      expect(printed()).not.toContain('already existed');
    });

    it('does not print a password the caller chose', async () => {
      answerWith({ id: 5, name: 'Example Org', existingAccount: false });

      await createOrg('--password', 'chosen-secret');

      expect(sentPassword()).toBe('chosen-secret');
      expect(printed()).toContain(
        'Created organization 5 "Example Org" with admin boss@example.com',
      );
      expect(printed()).not.toContain('chosen-secret');
      expect(printed()).not.toContain('Generated password');
    });

    it('treats a server that does not report reuse as a new account', async () => {
      answerWith({ id: 5, name: 'Example Org' });

      await createOrg();

      expect(printed()).toContain(`Generated password for boss@example.com: ${sentPassword()}`);
    });

    it('adds the generated password to the JSON output', async () => {
      answerWith({ id: 5, name: 'Example Org', existingAccount: false });

      await createOrg('--json');

      expect(JSON.parse(printed())).toMatchObject({
        id: 5,
        existingAccount: false,
        password: sentPassword(),
      });
    });

    it('leaves the password a caller chose out of the JSON output', async () => {
      answerWith({ id: 5, name: 'Example Org', existingAccount: false });

      await createOrg('--json', '--password', 'chosen-secret');

      expect(JSON.parse(printed())).not.toHaveProperty('password');
      expect(printed()).not.toContain('chosen-secret');
    });
  });

  describe('for an account that already existed', () => {
    it('says the account already existed and keeps its own password', async () => {
      answerWith({ id: 5, name: 'Example Org', existingAccount: true });

      await createOrg();

      expect(printed()).toContain(
        'Created organization 5 "Example Org" with admin boss@example.com',
      );
      expect(printed()).toContain(
        'The account boss@example.com already existed and is now an administrator of this organization.',
      );
      expect(printed()).toContain('It keeps its own password');
    });

    it('prints no password when none was chosen', async () => {
      answerWith({ id: 5, name: 'Example Org', existingAccount: true });

      await createOrg();

      expect(sentPassword().length).toBeGreaterThanOrEqual(6);
      expect(printed()).not.toContain(sentPassword());
      expect(printed()).not.toContain('Generated password');
      expect(printed()).not.toContain('shown once');
    });

    it('does not repeat the password the caller chose', async () => {
      answerWith({ id: 5, name: 'Example Org', existingAccount: true });

      await createOrg('--password', 'chosen-secret');

      expect(printed()).toContain('already existed');
      expect(printed()).not.toContain('chosen-secret');
    });

    it('reports the reuse in the JSON output without any password', async () => {
      answerWith({ id: 5, name: 'Example Org', existingAccount: true });

      await createOrg('--json');

      const emitted = JSON.parse(printed()) as Record<string, unknown>;
      expect(emitted).toMatchObject({ id: 5, existingAccount: true });
      expect(emitted).not.toHaveProperty('password');
      expect(printed()).not.toContain(sentPassword());
    });

    it('reports the reuse in the JSON output when the caller chose a password', async () => {
      answerWith({ id: 5, name: 'Example Org', existingAccount: true });

      await createOrg('--json', '--password', 'chosen-secret');

      const emitted = JSON.parse(printed()) as Record<string, unknown>;
      expect(emitted).toMatchObject({ existingAccount: true });
      expect(emitted).not.toHaveProperty('password');
      expect(printed()).not.toContain('chosen-secret');
    });
  });
});
