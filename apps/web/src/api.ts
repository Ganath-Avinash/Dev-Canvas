import type { BoardInfo, VersionInfo } from '@dev-canvas/shared';

// In dev, vite proxies /api to the gateway. In Docker, nginx does the same.
const BASE = import.meta.env.VITE_API_BASE ?? '/api';

export interface Session { token: string; tenantId: string; userId: string; boardId?: string; role?: 'view' | 'edit' }
export const isGuest = (s: Session) => !!s.boardId;

async function req<T>(path: string, init?: Omit<RequestInit, 'body'> & { token?: string; json?: unknown }): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    body: init?.json === undefined ? undefined : JSON.stringify(init.json),
    headers: { ...(init?.json === undefined ? {} : { 'content-type': 'application/json' }), ...(init?.token ? { authorization: `Bearer ${init.token}` } : {}) },
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? res.statusText);
  return res.json();
}

export const login = (tenantId: string, userId: string) => req<Session>('/auth/dev-login', { method: 'POST', json: { tenantId, userId } });
export const guestLogin = (share: string, name: string) => req<Session>('/auth/guest', { method: 'POST', json: { share, name } });

export const listBoards = (s: Session) => req<BoardInfo[]>('/boards', { token: s.token });
export const createBoard = (s: Session, name: string) => req<BoardInfo>('/boards', { method: 'POST', token: s.token, json: { name } });
export const getBoard = (s: Session, id: string) => req<BoardInfo>(`/boards/${id}`, { token: s.token });
export const updateBoard = (s: Session, id: string, patch: { name?: string; starred?: boolean }) =>
  req<BoardInfo>(`/boards/${id}`, { method: 'PATCH', token: s.token, json: patch });
export const deleteBoard = (s: Session, id: string) => req<{ ok: true }>(`/boards/${id}`, { method: 'DELETE', token: s.token });
export const duplicateBoard = (s: Session, id: string) => req<BoardInfo>(`/boards/${id}/duplicate`, { method: 'POST', token: s.token, json: {} });
export const createShare = (s: Session, id: string, role: 'view' | 'edit') =>
  req<{ token: string; role: string; expiresAt: string }>(`/boards/${id}/share`, { method: 'POST', token: s.token, json: { role } });

export const listVersions = (s: Session, id: string) => req<VersionInfo[]>(`/boards/${id}/versions`, { token: s.token });
export const saveVersion = (s: Session, id: string, label: string, records: unknown[]) =>
  req<VersionInfo>(`/boards/${id}/versions`, { method: 'POST', token: s.token, json: { label, records } });
export const getVersion = (s: Session, id: string, vid: string) =>
  req<VersionInfo & { records: unknown[] }>(`/boards/${id}/versions/${vid}`, { token: s.token });
export const deleteVersion = (s: Session, id: string, vid: string) => req<{ ok: true }>(`/boards/${id}/versions/${vid}`, { method: 'DELETE', token: s.token });

/** WebSocket base used by y-websocket: it appends /<room>?token=... */
export function wsBase(): string {
  const base = BASE.startsWith('http') ? BASE : `${location.origin}${BASE}`;
  return base.replace(/^http/, 'ws') + '/ws';
}
