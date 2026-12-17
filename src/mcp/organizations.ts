import type { OrganizationDTO, Page } from '../api/types.js';
import { ApiError, RefusedError } from '../cli/errors.js';
import type { McpSession } from './sessions.js';
import { optionalId, optionalString, pageIndex, pageSize } from './toolArgs.js';

const FORBIDDEN = 403;
const DEFAULT_LIMIT = 50;

export interface OrganizationSummary {
  id: number;
  name: string;
  type: string | null;
  tenantId: number | null;
  tenantName: string | null;
  numberOfVenues: number | null;
  numberOfSchemas: number | null;
  numberOfUsers: number | null;
  libraryPublisher: boolean;
  lastActivityDate: string | null;
}

export interface OrganizationList {
  total: number | null;
  organizations: OrganizationSummary[];
}

function summarize(organization: OrganizationDTO): OrganizationSummary {
  return {
    id: organization.id,
    name: organization.name,
    type: organization.type ?? null,
    tenantId: organization.tenantId ?? null,
    tenantName: organization.tenantName ?? null,
    numberOfVenues: organization.numberOfVenues ?? null,
    numberOfSchemas: organization.numberOfSchemas ?? null,
    numberOfUsers: organization.numberOfUsers ?? null,
    libraryPublisher: organization.libraryPublisher === true,
    lastActivityDate: organization.lastActivityDate ?? null,
  };
}

export async function listOrganizations(
  args: Record<string, unknown>,
  session: McpSession,
): Promise<OrganizationList> {
  const query = {
    search: optionalString(args, 'search'),
    tenantId: optionalId(args, 'tenantId'),
    size: pageSize(args, DEFAULT_LIMIT),
    page: pageIndex(args),
  };

  try {
    const page = await session.client.getJson<Page<OrganizationDTO>>('/api/admin/organizations/', {
      withOrg: false,
      query,
    });
    return {
      total: page.totalElements ?? null,
      organizations: (page.content ?? []).map(summarize),
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === FORBIDDEN) {
      throw new RefusedError(
        `The session on ${session.target.baseUrl} may not list organizations.`,
        'Listing organizations needs a user that holds ROLE_SUPER_ADMIN.',
      );
    }
    throw error;
  }
}
