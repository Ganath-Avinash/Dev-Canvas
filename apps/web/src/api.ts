import type { BoardInfo } from '@dev-canvas/shared';

// In dev, vite proxies /api to the gateway. In Docker, nginx does the same.
const BASE = import.meta.env.VITE_API_BASE ?? '/api';

export interface Session { token: string; tenantId: string; userId: string }

async function req<T>(path: string, init?: RequestInit & { token?: string }): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.token ? { authorization: `Bearer ${init.token}` } : {}) },
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? res.statusText);
  return res.json();
}

export const login = (tenantId: string, userId: string) =>
  req<Session>('/auth/dev-login', { method: 'POST', body: JSON.stringify({ tenantId, userId }) });
export const listBoards = (s: Session) => req<BoardInfo[]>('/boards', { token: s.token });
export const createBoard = (s: Session, name: string) =>
  req<BoardInfo>('/boards', { method: 'POST', token: s.token, body: JSON.stringify({ name }) });

/** WebSocket base used by y-websocket: it appends /<room>?token=... */
export function wsBase(): string {
  const base = BASE.startsWith('http') ? BASE : `${location.origin}${BASE}`;
  return base.replace(/^http/, 'ws') + '/ws';
}
