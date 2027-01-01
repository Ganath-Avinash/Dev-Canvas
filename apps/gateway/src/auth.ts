import { createHmac, timingSafeEqual } from 'node:crypto';
import type { TokenClaims } from '@dev-canvas/shared';

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** Minimal HS256 token. Enough for a course project; swap for a real IdP later. */
export function signToken(claims: Omit<TokenClaims, 'exp'>, secret: string, ttlSec = 8 * 3600): string {
  const payload: TokenClaims = { ...claims, exp: Math.floor(Date.now() / 1000) + ttlSec };
  const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64(JSON.stringify(payload));
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

export function verifyToken(token: string | undefined, secret: string): TokenClaims | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const expected = createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest();
  const given = Buffer.from(parts[2], 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString()) as TokenClaims;
    if (!claims.tenantId || !claims.userId || claims.exp < Date.now() / 1000) return null;
    return claims;
  } catch { return null; }
}
