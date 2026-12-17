import type { LoginResponse, UserOrganization, UserSummary } from './types.js';

function namedOrganization(organization: UserOrganization): UserOrganization {
  return { id: organization.id, name: organization.name, role: organization.role };
}

function namedUser(user: UserSummary): UserSummary {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    firstName: user.firstName,
    lastName: user.lastName,
    roles: user.roles,
    organizationId: user.organizationId,
    organizationName: user.organizationName,
    organizations: user.organizations?.map(namedOrganization),
  };
}

export function withNamedUserFields(response: LoginResponse): LoginResponse {
  return response.user ? { ...response, user: namedUser(response.user) } : response;
}
