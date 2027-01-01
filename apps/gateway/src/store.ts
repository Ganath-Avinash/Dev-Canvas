import pg from 'pg';
import type { BoardInfo } from '@dev-canvas/shared';

/** Persistence for board metadata and Yjs snapshots. Keys are `${tenantId}:${boardId}`. */
export interface Store {
  loadState(key: string): Promise<Uint8Array | null>;
  saveState(key: string, state: Uint8Array): Promise<void>;
  listBoards(tenantId: string): Promise<BoardInfo[]>;
  createBoard(tenantId: string, board: BoardInfo): Promise<void>;
  close(): Promise<void>;
}

export class MemoryStore implements Store {
  private states = new Map<string, Uint8Array>();
  private boards = new Map<string, BoardInfo[]>();
  async loadState(key: string) { return this.states.get(key) ?? null; }
  async saveState(key: string, state: Uint8Array) { this.states.set(key, state); }
  async listBoards(t: string) { return this.boards.get(t) ?? []; }
  async createBoard(t: string, b: BoardInfo) { this.boards.set(t, [...(this.boards.get(t) ?? []), b]); }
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
  async listBoards(tenantId: string) {
    const r = await this.pool.query('SELECT id, name, created_at FROM boards WHERE tenant_id=$1 ORDER BY created_at', [tenantId]);
    return r.rows.map((x) => ({ id: x.id, name: x.name, createdAt: x.created_at.toISOString() }));
  }
  async createBoard(tenantId: string, b: BoardInfo) {
    await this.pool.query('INSERT INTO boards (tenant_id, id, name) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [tenantId, b.id, b.name]);
  }
  async close() { await this.pool.end(); }
}

function splitKey(key: string): [string, string] {
  const i = key.indexOf(':');
  return [key.slice(0, i), key.slice(i + 1)];
}
