/** Message classes the rate limiter reasons about. */
export type MessageClass = 'doc-op' | 'presence' | 'control';

/** Claims carried in the access token. */
export interface TokenClaims {
  tenantId: string;
  userId: string;
  exp: number; // unix seconds
  /** Set on share-link and guest tokens: the token only opens this board. */
  boardId?: string;
  /** Guest tokens only. `view` is read-only, enforced by the gateway. */
  role?: 'view' | 'edit';
}

export interface BoardInfo {
  id: string;
  name: string;
  createdAt: string;
  updatedAt?: string;
  starred?: boolean;
}

export interface VersionInfo {
  id: string;
  label: string;
  createdAt: string;
  author: string;
  /** Number of records in the checkpoint. */
  size: number;
}

export interface Whoami {
  tenantId: string;
  userId: string;
  boardId?: string;
  role?: 'view' | 'edit';
}
