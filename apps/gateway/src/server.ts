import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import type { Limiter } from '@dev-canvas/limiter';
import type { BoardInfo, MessageClass, TokenClaims, Whoami } from '@dev-canvas/shared';
import { signToken, verifyToken } from './auth';
import { Room } from './rooms';
import { classify } from './rooms';
import type { Store } from './store';
import { limiterLatency, messages, registry, wsConnections } from './metrics';

export interface GatewayOptions {
  secret: string;
  store: Store;
  limiter: Limiter;
  redisUrl?: string;
  instanceId?: string;
  devLogin?: boolean;
  persistDelayMs?: number;
  /** Max document ops queued per connection while rate limited. Beyond it the client is disconnected and resyncs. */
  maxQueuedMessages?: number;
}

export interface Gateway {
  app: FastifyInstance;
  close(): Promise<void>;
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** userId carried by share tokens; guests swap it for their chosen name at /auth/guest. */
const SHARE_USER = '_share';
const cleanName = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 80) : '');

export async function buildGateway(opts: GatewayOptions): Promise<Gateway> {
  const instanceId = opts.instanceId ?? randomUUID();
  const maxQueue = opts.maxQueuedMessages ?? 2000;
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });
  await app.register(websocket, { options: { maxPayload: 2 * 1024 * 1024 } });

  const pub = opts.redisUrl ? new Redis(opts.redisUrl) : undefined;
  const sub = opts.redisUrl ? new Redis(opts.redisUrl) : undefined;
  const rooms = new Map<string, Promise<Room>>();

  sub?.on('messageBuffer', (channel: Buffer, msg: Buffer) => {
    const key = channel.toString().replace(/^dc:room:/, '');
    void rooms.get(key)?.then((r) => r.onRedis(msg));
  });

  function getRoom(key: string): Promise<Room> {
    let p = rooms.get(key);
    if (!p) {
      const room = new Room(key, { instanceId, store: opts.store, pub, sub, persistDelayMs: opts.persistDelayMs ?? 500 });
      p = room.init().then(() => room);
      rooms.set(key, p);
    }
    return p;
  }

  const claimsOf = (auth?: string) => verifyToken(auth?.replace(/^Bearer /, ''), opts.secret);

  /** Member claims for REST calls. Guest (share-link) tokens are scoped to one board and never pass. */
  const member = (req: FastifyRequest, reply: FastifyReply): TokenClaims | null => {
    const c = claimsOf(req.headers.authorization);
    if (!c) { void reply.code(401).send({ error: 'unauthorized' }); return null; }
    if (c.boardId) { void reply.code(403).send({ error: 'guest tokens cannot use this endpoint' }); return null; }
    return c;
  };
  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: 'board not found' });

  app.get('/health', async () => ({ ok: true, instance: instanceId }));
  app.get('/metrics', async (_req, reply) => reply.type(registry.contentType).send(await registry.metrics()));

  if (opts.devLogin) {
    // Dev only: anyone can mint a token for any tenant. Replace before a public demo.
    app.post<{ Body: { tenantId?: string; userId?: string } }>('/auth/dev-login', async (req, reply) => {
      const { tenantId, userId } = req.body ?? {};
      if (!tenantId || !userId || !ID_RE.test(tenantId) || !ID_RE.test(userId)) {
        return reply.code(400).send({ error: 'tenantId and userId must match [A-Za-z0-9_-]{1,64}' });
      }
      return { token: signToken({ tenantId, userId }, opts.secret), tenantId, userId };
    });
  }

  app.get('/auth/whoami', async (req, reply) => {
    const c = claimsOf(req.headers.authorization);
    if (!c) return reply.code(401).send({ error: 'unauthorized' });
    const who: Whoami = { tenantId: c.tenantId, userId: c.userId, boardId: c.boardId, role: c.role };
    return who;
  });

  // Exchange a share token plus a display name for a guest token scoped to one board.
  app.post<{ Body: { share?: string; name?: string } }>('/auth/guest', async (req, reply) => {
    const share = verifyToken(req.body?.share, opts.secret);
    const name = (req.body?.name ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32);
    if (!share || !share.boardId || share.userId !== SHARE_USER) return reply.code(401).send({ error: 'invalid or expired share link' });
    if (!name) return reply.code(400).send({ error: 'name required' });
    const userId = `${name}`;
    return {
      token: signToken({ tenantId: share.tenantId, userId, boardId: share.boardId, role: share.role ?? 'view' }, opts.secret, 8 * 3600),
      tenantId: share.tenantId, userId, boardId: share.boardId, role: share.role ?? 'view',
    };
  });

  app.get('/boards', async (req, reply) => {
    const c = member(req, reply); if (!c) return;
    return opts.store.listBoards(c.tenantId);
  });

  app.post<{ Body: { name?: string } }>('/boards', async (req, reply) => {
    const c = member(req, reply); if (!c) return;
    const name = cleanName(req.body?.name);
    if (!name) return reply.code(400).send({ error: 'name required' });
    const now = new Date().toISOString();
    const board: BoardInfo = { id: randomUUID().slice(0, 8), name, createdAt: now, updatedAt: now, starred: false };
    await opts.store.createBoard(c.tenantId, board);
    return board;
  });

  app.get<{ Params: { id: string } }>('/boards/:id', async (req, reply) => {
    const c = member(req, reply); if (!c) return;
    return (await opts.store.getBoard(c.tenantId, req.params.id)) ?? notFound(reply);
  });

  app.patch<{ Params: { id: string }; Body: { name?: string; starred?: boolean } }>('/boards/:id', async (req, reply) => {
    const c = member(req, reply); if (!c) return;
    const patch: { name?: string; starred?: boolean } = {};
    if (req.body?.name !== undefined) {
      const name = cleanName(req.body.name);
      if (!name) return reply.code(400).send({ error: 'name required' });
      patch.name = name;
    }
    if (typeof req.body?.starred === 'boolean') patch.starred = req.body.starred;
    return (await opts.store.updateBoard(c.tenantId, req.params.id, patch)) ?? notFound(reply);
  });

  app.delete<{ Params: { id: string } }>('/boards/:id', async (req, reply) => {
    const c = member(req, reply); if (!c) return;
    const key = `${c.tenantId}:${req.params.id}`;
    const live = rooms.get(key);
    if (live) { // close connected clients on this instance without writing the doc back
      rooms.delete(key);
      const room = await live;
      room.discard();
      room.closeAll(4404, 'board deleted');
    }
    return (await opts.store.deleteBoard(c.tenantId, req.params.id)) ? { ok: true } : notFound(reply);
  });

  app.post<{ Params: { id: string }; Body: { name?: string } }>('/boards/:id/duplicate', async (req, reply) => {
    const c = member(req, reply); if (!c) return;
    const src = await opts.store.getBoard(c.tenantId, req.params.id);
    if (!src) return notFound(reply);
    const key = `${c.tenantId}:${src.id}`;
    const live = rooms.get(key);
    if (live) await (await live).flush(); // pick up edits still waiting for the debounce
    const state = await opts.store.loadState(key);
    const now = new Date().toISOString();
    const copy: BoardInfo = { id: randomUUID().slice(0, 8), name: cleanName(req.body?.name) || `${src.name} (copy)`.slice(0, 80), createdAt: now, updatedAt: now, starred: false };
    await opts.store.createBoard(c.tenantId, copy);
    if (state) await opts.store.saveState(`${c.tenantId}:${copy.id}`, state);
    return copy;
  });

  app.post<{ Params: { id: string }; Body: { role?: string } }>('/boards/:id/share', async (req, reply) => {
    const c = member(req, reply); if (!c) return;
    if (!(await opts.store.getBoard(c.tenantId, req.params.id))) return notFound(reply);
    const role = req.body?.role === 'edit' ? 'edit' : 'view';
    const ttl = 7 * 24 * 3600;
    return {
      token: signToken({ tenantId: c.tenantId, userId: SHARE_USER, boardId: req.params.id, role }, opts.secret, ttl),
      role, expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    };
  });

  app.get<{ Params: { id: string } }>('/boards/:id/versions', async (req, reply) => {
    const c = member(req, reply); if (!c) return;
    return opts.store.listVersions(c.tenantId, req.params.id);
  });

  app.post<{ Params: { id: string }; Body: { label?: string; records?: unknown } }>(
    '/boards/:id/versions', { bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
      const c = member(req, reply); if (!c) return;
      if (!(await opts.store.getBoard(c.tenantId, req.params.id))) return notFound(reply);
      const records = req.body?.records;
      if (!Array.isArray(records)) return reply.code(400).send({ error: 'records must be an array' });
      const label = cleanName(req.body?.label) || `Checkpoint ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
      return opts.store.createVersion(c.tenantId, req.params.id, { label, author: c.userId, data: JSON.stringify(records), size: records.length });
    });

  app.get<{ Params: { id: string; vid: string } }>('/boards/:id/versions/:vid', async (req, reply) => {
    const c = member(req, reply); if (!c) return;
    const v = await opts.store.getVersion(c.tenantId, req.params.id, req.params.vid);
    if (!v) return reply.code(404).send({ error: 'version not found' });
    const { data, ...meta } = v;
    return { ...meta, records: JSON.parse(data) };
  });

  app.delete<{ Params: { id: string; vid: string } }>('/boards/:id/versions/:vid', async (req, reply) => {
    const c = member(req, reply); if (!c) return;
    return (await opts.store.deleteVersion(c.tenantId, req.params.id, req.params.vid)) ? { ok: true } : reply.code(404).send({ error: 'version not found' });
  });

  app.get<{ Params: { boardId: string }; Querystring: { token?: string } }>(
    '/ws/:boardId', { websocket: true },
    async (ws, req) => {
      const claims = verifyToken(req.query.token, opts.secret);
      const { boardId } = req.params;
      if (!claims || !ID_RE.test(boardId) || claims.userId === SHARE_USER) { ws.close(4401, 'unauthorized'); return; }
      if (claims.boardId && claims.boardId !== boardId) { ws.close(4403, 'token is for another board'); return; }
      const readOnly = claims.role === 'view';

      // Tenant id is part of the key: one tenant can never reach another tenant's board.
      const room = await getRoom(`${claims.tenantId}:${boardId}`);
      ws.binaryType = 'nodebuffer';
      wsConnections.inc();
      room.addConn(ws);

      // Document operations that hit the limit wait in a per-connection queue and are
      // retried in order. Presence is droppable: the next cursor update supersedes it.
      const queue: Uint8Array[] = [];
      let timer: NodeJS.Timeout | null = null;
      let notified = false;
      let chain: Promise<void> = Promise.resolve();
      let closed = false;

      const decide = async (cls: MessageClass) => {
        const t0 = process.hrtime.bigint();
        try {
          return await opts.limiter.admit({ tenantId: claims.tenantId, class: cls });
        } catch {
          // Limiter backend down (for example Redis): fail open rather than freeze every board.
          messages.inc({ tenant: claims.tenantId, class: cls, outcome: 'limiter-error' });
          return { allowed: true, retryAfterMs: 0, reason: 'ok' as const };
        } finally {
          limiterLatency.observe(Number(process.hrtime.bigint() - t0) / 1e9);
        }
      };
      const apply = (data: Uint8Array) => { try { room.handle(ws, data, readOnly); } catch { ws.close(1003, 'bad message'); } };
      const schedule = (ms: number) => {
        if (timer || closed) return;
        timer = setTimeout(() => { timer = null; chain = chain.then(drain); }, Math.max(10, Math.min(ms, 1000)));
      };
      const drain = async () => {
        while (queue.length && !closed) {
          const res = await decide('doc-op');
          if (!res.allowed) { schedule(res.retryAfterMs); return; }
          messages.inc({ tenant: claims.tenantId, class: 'doc-op', outcome: 'retried' });
          apply(queue.shift()!);
        }
        if (!queue.length) notified = false;
      };
      const enqueue = (data: Uint8Array, retryAfterMs: number) => {
        if (queue.length >= maxQueue) { ws.close(1013, 'overloaded'); return; }
        queue.push(data);
        messages.inc({ tenant: claims.tenantId, class: 'doc-op', outcome: 'queued' });
        if (!notified && ws.readyState === 1) {
          notified = true;
          ws.send(JSON.stringify({ type: 'rate-limited', retryAfterMs, queued: queue.length }));
        }
        schedule(retryAfterMs);
      };

      const onMessage = async (data: Uint8Array) => {
        const cls = classify(data);
        if (cls === 'presence') {
          const res = await decide(cls);
          messages.inc({ tenant: claims.tenantId, class: cls, outcome: res.allowed ? 'allowed' : 'dropped' });
          if (res.allowed) apply(data);
          return;
        }
        if (queue.length > 0 || timer) { enqueue(data, 0); return; } // keep order behind earlier ops
        const res = await decide(cls);
        if (res.allowed) {
          messages.inc({ tenant: claims.tenantId, class: cls, outcome: 'allowed' });
          apply(data);
        } else {
          enqueue(data, res.retryAfterMs);
        }
      };

      ws.on('message', (raw: Buffer) => {
        const data = new Uint8Array(raw);
        chain = chain.then(() => onMessage(data)).catch(() => {});
      });

      ws.on('close', async () => {
        closed = true;
        if (timer) clearTimeout(timer);
        queue.length = 0;
        wsConnections.dec();
        if (room.removeConn(ws)) {
          rooms.delete(room.key);
          await room.destroy();
        }
      });
    },
  );

  return {
    app,
    async close() {
      for (const p of rooms.values()) await (await p).destroy();
      await app.close();
      await pub?.quit();
      await sub?.quit();
      await opts.store.close();
    },
  };
}
