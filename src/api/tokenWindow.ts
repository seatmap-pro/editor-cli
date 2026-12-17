export interface TokenWindow {
  issuedAt: number | undefined;
  expiresAt: number;
}

function secondsClaim(claims: Record<string, unknown>, name: string): number | undefined {
  const value = claims[name];
  return typeof value === 'number' && Number.isFinite(value) ? value * 1000 : undefined;
}

export function tokenWindow(token: string | undefined): TokenWindow | undefined {
  if (typeof token !== 'string') return undefined;
  const segments = token.split('.');
  if (segments.length !== 3) return undefined;

  try {
    const payload: unknown = JSON.parse(
      Buffer.from(segments[1] ?? '', 'base64url').toString('utf8'),
    );
    if (typeof payload !== 'object' || payload === null) return undefined;
    const claims = payload as Record<string, unknown>;
    const expiresAt = secondsClaim(claims, 'exp');
    if (expiresAt === undefined) return undefined;
    return { issuedAt: secondsClaim(claims, 'iat'), expiresAt };
  } catch {
    return undefined;
  }
}
