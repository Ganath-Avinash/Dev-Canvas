import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { Redis } from 'ioredis';
import { RedisTokenBucketLimiter, TokenBucketLimiter } from '@dev-canvas/limiter';
import { buildGateway, type Gateway } from './server';
import { MemoryStore } from './store';
import { signToken } from './auth';

const REDIS = process.env.REDIS_URL;
const SECRET = 's3cret';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Tiny Yjs client speaking the same wire protocol as y-websocket. */
class Client {
  doc = new Y.Doc();
  ws: WebSocket;
  limited = 0;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.binaryType = 'nodebuffer';
    this.doc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === 'remote') return;
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, 0);
      syncProtocol.writeUpdate(e, u);
      if (this.ws.readyState === 1) this.ws.send(encoding.toUint8Array(e));
    });
    this.ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (!isBinary) { this.limited++; return; }
      const dec = decoding.createDecoder(new Uint8Array(data));
      if (decoding.readVarUint(dec) !== 0) return;
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, 0);
      syncProtocol.readSyncMessage(dec, e, this.doc, 'remote');
      if (encoding.length(e) > 1) this.ws.send(encoding.toUint8Array(e));
    });
    this.ws.on('open', () => {
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, 0);
      syncProtocol.writeSyncStep1(e, this.doc);
      this.ws.send(encoding.toUint8Array(e));
    });
  }
  opened() { return new Promise<void>((res) => this.ws.once('open', () => res())); }
  close() { this.ws.close(); }
}

const tokenFor = (tenantId: string) => signToken({ tenantId, userId: 'u' }, SECRET);

describe.skipIf(!REDIS)('gateway cluster', () => {
  let a: Gateway, b: Gateway, portA: number, portB: number;
  const store = new MemoryStore();

  beforeAll(async () => {
    const redis = new Redis(REDIS!);
    await redis.flushdb();
    const limiter = () => new RedisTokenBucketLimiter(redis, { capacity: 1000, refillPerSec: 1000 });
    a = await buildGateway({ secret: SECRET, store, limiter: limiter(), redisUrl: REDIS, instanceId: 'A', persistDelayMs: 50 });
    b = await buildGateway({ secret: SECRET, store, limiter: limiter(), redisUrl: REDIS, instanceId: 'B', persistDelayMs: 50 });
    await a.app.listen({ port: 0 }); await b.app.listen({ port: 0 });
    portA = (a.app.server.address() as { port: number }).port;
    portB = (b.app.server.address() as { port: number }).port;
  });
  afterAll(async () => { await a.close(); await b.close(); });

  const url = (port: number, board: string, tenant: string) => `ws://127.0.0.1:${port}/ws/${board}?token=${tokenFor(tenant)}`;

  it('syncs edits between clients on different gateway instances', async () => {
    const c1 = new Client(url(portA, 'b1', 'acme'));
    const c2 = new Client(url(portB, 'b1', 'acme'));
    await Promise.all([c1.opened(), c2.opened()]);
    await sleep(150);
    c1.doc.getMap('records').set('shape:1', { x: 1 });
    await sleep(250);
    expect(c2.doc.getMap('records').get('shape:1')).toEqual({ x: 1 });
    c2.doc.getMap('records').set('shape:2', { x: 2 });
    await sleep(250);
    expect(c1.doc.getMap('records').get('shape:2')).toEqual({ x: 2 });
    c1.close(); c2.close();
  });

  it('isolates tenants: same board id, different tenant, no leakage', async () => {
    const c1 = new Client(url(portA, 'shared', 'acme'));
    const c2 = new Client(url(portB, 'shared', 'globex'));
    await Promise.all([c1.opened(), c2.opened()]);
    await sleep(150);
    c1.doc.getMap('records').set('secret', 'acme-only');
    await sleep(250);
    expect(c2.doc.getMap('records').get('secret')).toBeUndefined();
    c1.close(); c2.close();
  });

  it('rejects bad tokens', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${portA}/ws/b1?token=nope`);
    const code = await new Promise<number>((res) => ws.on('close', (c) => res(c)));
    expect(code).toBe(4401);
  });

  it('persists state so a late joiner on another instance sees it', async () => {
    const c1 = new Client(url(portA, 'persist', 'acme'));
    await c1.opened();
    await sleep(100);
    c1.doc.getMap('records').set('k', 'v');
    await sleep(300);
    c1.close();
    await sleep(200);
    const c2 = new Client(url(portB, 'persist', 'acme'));
    await c2.opened();
    await sleep(300);
    expect(c2.doc.getMap('records').get('k')).toBe('v');
    c2.close();
  });
});

describe('rate limiting at the gateway', () => {
  it('queues over-budget document ops and delivers all of them, in order, to a peer', async () => {
    const gw = await buildGateway({ secret: SECRET, store: new MemoryStore(), limiter: new TokenBucketLimiter({ capacity: 3, refillPerSec: 40 }) });
    await gw.app.listen({ port: 0 });
    const port = (gw.app.server.address() as { port: number }).port;
    const sender = new Client(`ws://127.0.0.1:${port}/ws/x?token=${tokenFor('t')}`);
    const peer = new Client(`ws://127.0.0.1:${port}/ws/x?token=${tokenFor('t')}`);
    await Promise.all([sender.opened(), peer.opened()]);
    await sleep(300);
    for (let i = 0; i < 12; i++) sender.doc.getMap('m').set(`k${i}`, i);
    await sleep(100);
    expect(sender.limited).toBeGreaterThan(0); // told it is being throttled
    expect(Object.keys(peer.doc.getMap('m').toJSON()).length).toBeLessThan(12); // not all through yet
    await sleep(1200);
    expect(peer.doc.getMap('m').toJSON()).toEqual(sender.doc.getMap('m').toJSON()); // nothing lost
    expect(Object.keys(peer.doc.getMap('m').toJSON()).length).toBe(12);
    sender.close(); peer.close();
    await gw.close();
  });

  it('disconnects a client whose queue overflows so it can resync', async () => {
    const gw = await buildGateway({
      secret: SECRET, store: new MemoryStore(), maxQueuedMessages: 3,
      limiter: new TokenBucketLimiter({ capacity: 1, refillPerSec: 0.01 }),
    });
    await gw.app.listen({ port: 0 });
    const port = (gw.app.server.address() as { port: number }).port;
    const c = new Client(`ws://127.0.0.1:${port}/ws/x?token=${tokenFor('t')}`);
    await c.opened();
    const closed = new Promise<number>((res) => c.ws.on('close', (code) => res(code)));
    await sleep(100);
    for (let i = 0; i < 10; i++) c.doc.getMap('m').set(`k${i}`, i);
    expect(await closed).toBe(1013);
    await gw.close();
  });

  it('fails open when the limiter backend throws', async () => {
    const broken = { name: 'broken', admit: async () => { throw new Error('redis down'); } };
    const gw = await buildGateway({ secret: SECRET, store: new MemoryStore(), limiter: broken });
    await gw.app.listen({ port: 0 });
    const port = (gw.app.server.address() as { port: number }).port;
    const a = new Client(`ws://127.0.0.1:${port}/ws/x?token=${tokenFor('t')}`);
    const b = new Client(`ws://127.0.0.1:${port}/ws/x?token=${tokenFor('t')}`);
    await Promise.all([a.opened(), b.opened()]);
    await sleep(200);
    a.doc.getMap('m').set('k', 1);
    await sleep(200);
    expect(b.doc.getMap('m').get('k')).toBe(1);
    a.close(); b.close();
    await gw.close();
  });
});
