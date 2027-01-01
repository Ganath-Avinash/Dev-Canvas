import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import type { Limiter } from '@dev-canvas/limiter';
import type { BoardInfo } from '@dev-canvas/shared';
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
}

export interface Gateway {
  app: FastifyInstance;
  close(): Promise<void>;
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export async function buildGateway(opts: GatewayOptions): Promise<Gateway> {
  const instanceId = opts.instanceId ?? randomUUID();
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

  app.get('/boards', async (req, reply) => {
    const c = claimsOf(req.headers.authorization);
    if (!c) return reply.code(401).send({ error: 'unauthorized' });
    return opts.store.listBoards(c.tenantId);
  });

  app.post<{ Body: { name?: string } }>('/boards', async (req, reply) => {
    const c = claimsOf(req.headers.authorization);
    if (!c) return reply.code(401).send({ error: 'unauthorized' });
    const name = (req.body?.name ?? '').trim().slice(0, 80);
    if (!name) return reply.code(400).send({ error: 'name required' });
    const board: BoardInfo = { id: randomUUID().slice(0, 8), name, createdAt: new Date().toISOString() };
    await opts.store.createBoard(c.tenantId, board);
    return board;
  });

  app.get<{ Params: { boardId: string }; Querystring: { token?: string } }>(
    '/ws/:boardId', { websocket: true },
    async (ws, req) => {
      const claims = verifyToken(req.query.token, opts.secret);
      const { boardId } = req.params;
      if (!claims || !ID_RE.test(boardId)) { ws.close(4401, 'unauthorized'); return; }

      // Tenant id is part of the key: one tenant can never reach another tenant's board.
      const room = await getRoom(`${claims.tenantId}:${boardId}`);
      ws.binaryType = 'nodebuffer';
      wsConnections.inc();
      room.addConn(ws);

      ws.on('message', async (raw: Buffer) => {
        const data = new Uint8Array(raw);
        const cls = classify(data);
        const t0 = process.hrtime.bigint();
        const res = await opts.limiter.admit({ tenantId: claims.tenantId, class: cls });
        limiterLatency.observe(Number(process.hrtime.bigint() - t0) / 1e9);
        messages.inc({ tenant: claims.tenantId, class: cls, outcome: res.allowed ? 'allowed' : 'rejected' });
        if (!res.allowed) {
          // Baseline behaviour: drop and tell the client. Yjs re-sync heals dropped doc ops.
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'rate-limited', class: cls, retryAfterMs: res.retryAfterMs }));
          return;
        }
        try { room.handle(ws, data); } catch { ws.close(1003, 'bad message'); }
      });

      ws.on('close', async () => {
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
