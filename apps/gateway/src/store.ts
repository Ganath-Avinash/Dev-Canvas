import pg from 'pg';
import { randomUUID } from 'node:crypto';
import type { BoardInfo, VersionInfo } from '@dev-canvas/shared';

export interface BoardPatch { name?: string; starred?: boolean }
export interface VersionRecord extends VersionInfo { data: string }

/** Persistence for board metadata, Yjs snapshots and version checkpoints. Keys are `${tenantId}:${boardId}`. */
export interface Store {
  loadState(key: string): Promise<Uint8Array | null>;
  saveState(key: string, state: Uint8Array): Promise<void>;
  listBoards(tenantId: string): Promise<BoardInfo[]>;
  getBoard(tenantId: string, id: string): Promise<BoardInfo | null>;
  createBoard(tenantId: string, board: BoardInfo): Promise<void>;
  updateBoard(tenantId: string, id: string, patch: BoardPatch): Promise<BoardInfo | null>;
  deleteBoard(tenantId: string, id: string): Promise<boolean>;
  listVersions(tenantId: string, boardId: string): Promise<VersionInfo[]>;
  createVersion(tenantId: string, boardId: string, v: { label: string; author: string; data: string; size: number }): Promise<VersionInfo>;
  getVersion(tenantId: string, boardId: string, versionId: string): Promise<VersionRecord | null>;
  deleteVersion(tenantId: string, boardId: string, versionId: string): Promise<boolean>;
  close(): Promise<void>;
}

const MAX_VERSIONS = 50;
const info = (v: VersionRecord): VersionInfo => ({ id: v.id, label: v.label, createdAt: v.createdAt, author: v.author, size: v.size });

export class MemoryStore implements Store {
  private states = new Map<string, Uint8Array>();
  private boards = new Map<string, BoardInfo[]>();
  private versions = new Map<string, VersionRecord[]>();

  async loadState(key: string) { return this.states.get(key) ?? null; }
  async saveState(key: string, state: Uint8Array) {
    this.states.set(key, state);
    const [t, id] = splitKey(key);
    const b = this.boards.get(t)?.find((x) => x.id === id);
    if (b) b.updatedAt = new Date().toISOString();
  }
  async listBoards(t: string) { return (this.boards.get(t) ?? []).map((b) => ({ ...b })); }
  async getBoard(t: string, id: string) { const b = this.boards.get(t)?.find((x) => x.id === id); return b ? { ...b } : null; }
  async createBoard(t: string, b: BoardInfo) {
    this.boards.set(t, [...(this.boards.get(t) ?? []), { starred: false, updatedAt: b.createdAt, ...b }]);
  }
  async updateBoard(t: string, id: string, patch: BoardPatch) {
    const b = this.boards.get(t)?.find((x) => x.id === id);
    if (!b) return null;
    if (patch.name !== undefined) b.name = patch.name;
    if (patch.starred !== undefined) b.starred = patch.starred;
    return { ...b };
  }
  async deleteBoard(t: string, id: string) {
    const list = this.boards.get(t) ?? [];
    const i = list.findIndex((x) => x.id === id);
    if (i < 0) return false;
    list.splice(i, 1);
    this.states.delete(`${t}:${id}`);
    this.versions.delete(`${t}:${id}`);
    return true;
  }
  async listVersions(t: string, b: string) { return (this.versions.get(`${t}:${b}`) ?? []).map(info).reverse(); }
  async createVersion(t: string, b: string, v: { label: string; author: string; data: string; size: number }) {
    const rec: VersionRecord = { id: randomUUID().slice(0, 8), createdAt: new Date().toISOString(), ...v };
    const list = [...(this.versions.get(`${t}:${b}`) ?? []), rec].slice(-MAX_VERSIONS);
    this.versions.set(`${t}:${b}`, list);
    return info(rec);
  }
  async getVersion(t: string, b: string, id: string) { return this.versions.get(`${t}:${b}`)?.find((v) => v.id === id) ?? null; }
  async deleteVersion(t: string, b: string, id: string) {
    const list = this.versions.get(`${t}:${b}`) ?? [];
    const i = list.findIndex((v) => v.id === id);
    if (i < 0) return false;
    list.splice(i, 1);
    return true;
  }
  async close() {}
}

export class PgStore implements Store {
  private pool: pg.Pool;
  constructor(url: string) { this.pool = new pg.Pool({ connectionString: url, max: 5 }); }

  async init() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS boards (
        tenant_id text NOT NULL, id text NOT NULL, name text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        state bytea, updated_at timestamptz,
        PRIMARY KEY (tenant_id, id)
      )`);
    await this.pool.query('ALTER TABLE boards ADD COLUMN IF NOT EXISTS starred boolean NOT NULL DEFAULT false');
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS board_versions (
        id text PRIMARY KEY, tenant_id text NOT NULL, board_id text NOT NULL,
        label text NOT NULL, author text NOT NULL, size int NOT NULL, data text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
    await this.pool.query('CREATE INDEX IF NOT EXISTS board_versions_board ON board_versions (tenant_id, board_id, created_at)');
  }
  async loadState(key: string) {
    const [tenant, id] = splitKey(key);
    const r = await this.pool.query('SELECT state FROM boards WHERE tenant_id=$1 AND id=$2', [tenant, id]);
    return r.rows[0]?.state ? new Uint8Array(r.rows[0].state) : null;
  }
  async saveState(key: string, state: Uint8Array) {
    const [tenant, id] = splitKey(key);
    // Upsert so a board opened by URL still persists even if never created via the API.
    await this.pool.query(
      `INSERT INTO boards (tenant_id, id, name, state, updated_at) VALUES ($1,$2,$2,$3,now())
       ON CONFLICT (tenant_id, id) DO UPDATE SET state=$3, updated_at=now()`,
      [tenant, id, Buffer.from(state)]);
  }
  private row = (x: { id: string; name: string; created_at: Date; updated_at: Date | null; starred: boolean }): BoardInfo => ({
    id: x.id, name: x.name, createdAt: x.created_at.toISOString(),
    updatedAt: (x.updated_at ?? x.created_at).toISOString(), starred: x.starred,
  });
  async listBoards(tenantId: string) {
    const r = await this.pool.query('SELECT id, name, created_at, updated_at, starred FROM boards WHERE tenant_id=$1 ORDER BY created_at', [tenantId]);
    return r.rows.map(this.row);
  }
  async getBoard(tenantId: string, id: string) {
    const r = await this.pool.query('SELECT id, name, created_at, updated_at, starred FROM boards WHERE tenant_id=$1 AND id=$2', [tenantId, id]);
    return r.rows[0] ? this.row(r.rows[0]) : null;
  }
  async createBoard(tenantId: string, b: BoardInfo) {
    await this.pool.query('INSERT INTO boards (tenant_id, id, name, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [tenantId, b.id, b.name, b.createdAt]);
  }
  async updateBoard(tenantId: string, id: string, p: BoardPatch) {
    const r = await this.pool.query(
      `UPDATE boards SET name=COALESCE($3,name), starred=COALESCE($4,starred) WHERE tenant_id=$1 AND id=$2
       RETURNING id, name, created_at, updated_at, starred`, [tenantId, id, p.name ?? null, p.starred ?? null]);
    return r.rows[0] ? this.row(r.rows[0]) : null;
  }
  async deleteBoard(tenantId: string, id: string) {
    await this.pool.query('DELETE FROM board_versions WHERE tenant_id=$1 AND board_id=$2', [tenantId, id]);
    const r = await this.pool.query('DELETE FROM boards WHERE tenant_id=$1 AND id=$2', [tenantId, id]);
    return (r.rowCount ?? 0) > 0;
  }
  async listVersions(t: string, b: string) {
    const r = await this.pool.query('SELECT id, label, author, size, created_at FROM board_versions WHERE tenant_id=$1 AND board_id=$2 ORDER BY created_at DESC', [t, b]);
    return r.rows.map((x) => ({ id: x.id, label: x.label, author: x.author, size: x.size, createdAt: x.created_at.toISOString() }));
  }
  async createVersion(t: string, b: string, v: { label: string; author: string; data: string; size: number }) {
    const id = randomUUID().slice(0, 8);
    const r = await this.pool.query(
      'INSERT INTO board_versions (id, tenant_id, board_id, label, author, size, data) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING created_at',
      [id, t, b, v.label, v.author, v.size, v.data]);
    await this.pool.query(
      `DELETE FROM board_versions WHERE tenant_id=$1 AND board_id=$2 AND id NOT IN
       (SELECT id FROM board_versions WHERE tenant_id=$1 AND board_id=$2 ORDER BY created_at DESC LIMIT ${MAX_VERSIONS})`, [t, b]);
    return { id, label: v.label, author: v.author, size: v.size, createdAt: r.rows[0].created_at.toISOString() };
  }
  async getVersion(t: string, b: string, id: string) {
    const r = await this.pool.query('SELECT id, label, author, size, data, created_at FROM board_versions WHERE tenant_id=$1 AND board_id=$2 AND id=$3', [t, b, id]);
    const x = r.rows[0];
    return x ? { id: x.id, label: x.label, author: x.author, size: x.size, data: x.data, createdAt: x.created_at.toISOString() } : null;
  }
  async deleteVersion(t: string, b: string, id: string) {
    const r = await this.pool.query('DELETE FROM board_versions WHERE tenant_id=$1 AND board_id=$2 AND id=$3', [t, b, id]);
    return (r.rowCount ?? 0) > 0;
  }
  async close() { await this.pool.end(); }
}

function splitKey(key: string): [string, string] {
  const i = key.indexOf(':');
  return [key.slice(0, i), key.slice(i + 1)];
}
