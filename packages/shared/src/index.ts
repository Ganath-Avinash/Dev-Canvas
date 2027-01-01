/** Message classes the rate limiter reasons about. */
export type MessageClass = 'doc-op' | 'presence' | 'control';

/** Claims carried in the access token. */
export interface TokenClaims {
  tenantId: string;
  userId: string;
  exp: number; // unix seconds
}

export interface BoardInfo {
  id: string;
  name: string;
  createdAt: string;
}
