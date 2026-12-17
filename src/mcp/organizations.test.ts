import { describe, expect, it } from 'vitest';
import type { ApiClient, RequestOptions } from '../api/client.js';
import { ApiError, RefusedError } from '../cli/errors.js';
import { listOrganizations } from './organizations.js';
import { RpcError } from './protocol.js';
import { fixedSlot } from './sessions.js';
import type { McpSession } from './sessions.js';
import { availableTools, findTool, listedInputSchema } from './tools.js';

const BASE_URL = 'https://editor.example.com';
const ENDPOINT = '/api/admin/organizations/';

const STORED = {
  id: 7,
  name: 'Example Arena Group',
  type: 'CUSTOMER',
  tenantId: 1,
  tenantName: 'default',
  numberOfVenues: 3,
  numberOfSchemas: 9,
  numberOfUsers: 2,
  libraryPublisher: true,
  lastActivityDate: '2030-01-02T03:04:05.000+00:00',
  publicKey: '11111111-2222-3333-4444-555555555555',
  privateKey: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  organizationToken: 'organization-token-value',
  config: { integration: 'settings' },
  planName: 'Enterprise',
};

interface Seen {
  path: string;
  options: RequestOptions;
}

function sessionAnswering(answer: () => unknown, seen: Seen[] = []): McpSession {
  const client = {
    getJson: async (path: string, options: RequestOptions = {}) => {
      seen.push({ path, options });
      return answer();
    },
  } as unknown as ApiClient;
  return {
    client,
    target: {
      profileName: 'test',
      baseUrl: BASE_URL,
      token: 'token',
      refreshToken: undefined,
      orgId: 4,
    },
  };
}

function sessionWith(content: unknown[], seen: Seen[] = []): McpSession {
  return sessionAnswering(() => ({ content, totalElements: content.length }), seen);
}

describe('listOrganizations', () => {
  it('returns each organization with its tenant and counts', async () => {
    const result = await listOrganizations({}, sessionWith([STORED]));

    expect(result).toEqual({
      total: 1,
      organizations: [
        {
          id: 7,
          name: 'Example Arena Group',
          type: 'CUSTOMER',
          tenantId: 1,
          tenantName: 'default',
          numberOfVenues: 3,
          numberOfSchemas: 9,
          numberOfUsers: 2,
          libraryPublisher: true,
          lastActivityDate: '2030-01-02T03:04:05.000+00:00',
        },
      ],
    });
  });

  it('keeps keys, tokens and settings out of the answer', async () => {
    const answer = JSON.stringify(await listOrganizations({}, sessionWith([STORED])));

    expect(answer).not.toContain(STORED.publicKey);
    expect(answer).not.toContain(STORED.privateKey);
    expect(answer).not.toContain(STORED.organizationToken);
    expect(answer).not.toContain('config');
    expect(answer).not.toContain('integration');
  });

  it('fills what the instance left out', async () => {
    const result = await listOrganizations({}, sessionWith([{ id: 1, name: 'Bare' }]));

    expect(result.organizations).toEqual([
      {
        id: 1,
        name: 'Bare',
        type: null,
        tenantId: null,
        tenantName: null,
        numberOfVenues: null,
        numberOfSchemas: null,
        numberOfUsers: null,
        libraryPublisher: false,
        lastActivityDate: null,
      },
    ]);
  });

  it('reports an empty answer as no organizations', async () => {
    const result = await listOrganizations(
      {},
      sessionAnswering(() => ({})),
    );

    expect(result).toEqual({ total: null, organizations: [] });
  });

  it('asks the administration endpoint without the profile organization', async () => {
    const seen: Seen[] = [];

    await listOrganizations({}, sessionWith([], seen));

    expect(seen).toHaveLength(1);
    expect(seen[0]?.path).toBe(ENDPOINT);
    expect(seen[0]?.options.withOrg).toBe(false);
    expect(seen[0]?.options.query).toEqual({
      search: undefined,
      tenantId: undefined,
      size: 50,
      page: 0,
    });
  });

  it('passes the filters and the page on', async () => {
    const seen: Seen[] = [];

    await listOrganizations(
      { search: 'arena', tenantId: 3, limit: 25, page: 2 },
      sessionWith([], seen),
    );

    expect(seen[0]?.options.query).toEqual({ search: 'arena', tenantId: 3, size: 25, page: 2 });
  });

  it.each([0, -1, 1.5, '3'])('rejects the tenant id %j', async (tenantId) => {
    const seen: Seen[] = [];

    await expect(listOrganizations({ tenantId }, sessionWith([], seen))).rejects.toBeInstanceOf(
      RpcError,
    );
    expect(seen).toHaveLength(0);
  });

  it('explains a refusal by the instance', async () => {
    const refused = sessionAnswering(() => {
      throw new ApiError('GET', ENDPOINT, 403, '');
    });

    const failure = await listOrganizations({}, refused).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(RefusedError);
    expect((failure as RefusedError).message).toContain(BASE_URL);
    expect((failure as RefusedError).hint).toContain('ROLE_SUPER_ADMIN');
  });

  it('passes any other failure on unchanged', async () => {
    const broken = sessionAnswering(() => {
      throw new ApiError('GET', ENDPOINT, 500, 'boom');
    });

    const failure = await listOrganizations({}, broken).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(500);
  });
});

describe('seatmap_list_organizations', () => {
  it('is served without write access', () => {
    const served = availableTools(false).map((tool) => tool.name);

    expect(served).toContain('seatmap_list_organizations');
    expect(findTool('seatmap_list_organizations', false).mutating).toBe(false);
  });

  it('takes the paging arguments of the other lists and a tenant', () => {
    const tool = findTool('seatmap_list_organizations', false);

    expect(Object.keys(tool.inputSchema.properties).sort()).toEqual([
      'limit',
      'page',
      'search',
      'tenantId',
    ]);
  });

  it('asks which instance when several are served', () => {
    const tool = findTool('seatmap_list_organizations', false);
    const first = sessionWith([]);
    const second = sessionWith([]);

    const listed = listedInputSchema(tool, [fixedSlot(first), fixedSlot(second)]);

    expect(listed.required).toContain('profile');
  });

  it('lists the organizations of the session it is called with', async () => {
    const seen: Seen[] = [];
    const session = sessionWith([STORED], seen);
    const tool = findTool('seatmap_list_organizations', false);

    const result = await tool.run(
      { limit: 5 },
      {
        ...session,
        slots: [fixedSlot(session)],
        allowWrite: false,
        keepAlive: false,
        root: undefined,
      },
    );

    expect(seen[0]?.path).toBe(ENDPOINT);
    expect(seen[0]?.options.query?.['size']).toBe(5);
    expect(result).toMatchObject({ total: 1, organizations: [{ id: 7, tenantName: 'default' }] });
  });
});
