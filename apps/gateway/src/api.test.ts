import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { TokenBucketLimiter } from '@dev-canvas/limiter';
import { buildGateway, type Gateway } from './server';
import { MemoryStore } from './store';

const SECRET = 'test-secret';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let gw: Gateway;
let port: number;
const call = async (method: string, path: string, token?: string, body?: unknown) => {
  const res = await gw.app.inject({
    method: method as 'GET', url: path, payload: body as object | undefined,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { status: res.statusCode, body: res.body ? res.json() : null };
};
const login = async (tenantId: string, userId = 'ana') => (await call('POST', '/auth/dev-login', undefined, { tenantId, userId })).body.token as string;

beforeAll(async () => {
  gw = await buildGateway({
    secret: SECRET, store: new MemoryStore(), devLogin: true, persistDelayMs: 20,
    limiter: new TokenBucketLimiter({ capacity: 1000, refillPerSec: 1000 }),
  });
  await gw.app.listen({ port: 0 });
  port = (gw.app.server.address() as { port: number }).port;
});
afterAll(async () => { await gw.close(); });

describe('board management', () => {
  it('creates, lists, renames, stars and deletes a board', async () => {
    const t = await login('acme');
    const b = (await call('POST', '/boards', t, { name: '  Sprint plan ' })).body;
    expect(b.name).toBe('Sprint plan');
    expect(b.starred).toBe(false);
    expect((await call('GET', '/boards', t)).body).toHaveLength(1);
    const up = await call('PATCH', `/boards/${b.id}`, t, { name: 'Sprint 12', starred: true });
    expect(up.body).toMatchObject({ name: 'Sprint 12', starred: true });
    expect((await call('PATCH', `/boards/${b.id}`, t, { name: '   ' })).status).toBe(400);
    expect((await call('DELETE', `/boards/${b.id}`, t)).status).toBe(200);
    expect((await call('GET', `/boards/${b.id}`, t)).status).toBe(404);
    expect((await call('DELETE', `/boards/${b.id}`, t)).status).toBe(404);
  });

  it('never shows or changes another tenant\'s boards', async () => {
    const a = await login('acme'), g = await login('globex');
    const b = (await call('POST', '/boards', a, { name: 'private' })).body;
    expect((await call('GET', '/boards', g)).body.find((x: { id: string }) => x.id === b.id)).toBeUndefined();
    expect((await call('PATCH', `/boards/${b.id}`, g, { name: 'hijack' })).status).toBe(404);
    expect((await call('DELETE', `/boards/${b.id}`, g)).status).toBe(404);
    expect((await call('POST', `/boards/${b.id}/duplicate`, g)).status).toBe(404);
    expect((await call('GET', `/boards/${b.id}/versions`, g)).body).toEqual([]);
    expect((await call('GET', '/boards')).status).toBe(401);
  });

  it('duplicates a board with its saved content', async () => {
    const t = await login('dup');
    const b = (await call('POST', '/boards', t, { name: 'orig' })).body;
    const c = openWs(b.id, t);
    await c.opened(); await sleep(100);
    c.doc.getMap('records').set('shape:1', { hello: 'world' });
    await sleep(200);
    const copy = (await call('POST', `/boards/${b.id}/duplicate`, t)).body;
    expect(copy.name).toBe('orig (copy)');
    expect(copy.id).not.toBe(b.id);
    const c2 = openWs(copy.id, t);
    await c2.opened(); await sleep(300);
    expect(c2.doc.getMap('records').get('shape:1')).toEqual({ hello: 'world' });
    c.close(); c2.close();
  });

  it('closes live connections and does not resurrect a deleted board', async () => {
    const t = await login('del');
    const b = (await call('POST', '/boards', t, { name: 'gone' })).body;
    const c = openWs(b.id, t);
    await c.opened(); await sleep(100);
    const closed = new Promise<number>((res) => c.ws.on('close', (code) => res(code)));
    c.doc.getMap('records').set('k', 1);
    await call('DELETE', `/boards/${b.id}`, t);
    expect(await closed).toBe(4404);
    await sleep(100);
    expect((await call('GET', `/boards/${b.id}`, t)).status).toBe(404);
  });
});

describe('version history', () => {
  it('stores checkpoints and returns their records', async () => {
    const t = await login('vers');
    const b = (await call('POST', '/boards', t, { name: 'v' })).body;
    const recs = [{ id: 'shape:1', typeName: 'shape' }, { id: 'shape:2', typeName: 'shape' }];
    const v = (await call('POST', `/boards/${b.id}/versions`, t, { label: 'before refactor', records: recs })).body;
    expect(v).toMatchObject({ label: 'before refactor', size: 2, author: 'ana' });
    expect((await call('GET', `/boards/${b.id}/versions`, t)).body).toHaveLength(1);
    expect((await call('GET', `/boards/${b.id}/versions/${v.id}`, t)).body.records).toEqual(recs);
    expect((await call('POST', `/boards/${b.id}/versions`, t, { records: 'nope' })).status).toBe(400);
    expect((await call('DELETE', `/boards/${b.id}/versions/${v.id}`, t)).status).toBe(200);
    expect((await call('GET', `/boards/${b.id}/versions/${v.id}`, t)).status).toBe(404);
  });
});

describe('share links', () => {
  async function guest(role: 'view' | 'edit') {
    const t = await login('share', 'owner');
    const b = (await call('POST', '/boards', t, { name: 'shared' })).body;
    const share = (await call('POST', `/boards/${b.id}/share`, t, { role })).body;
    const g = (await call('POST', '/auth/guest', undefined, { share: share.token, name: 'Bo B' })).body;
    return { t, b, share, g };
  }

  it('turns a share token plus a name into a guest token for that board only', async () => {
    const { b, g, share } = await guest('view');
    expect(g).toMatchObject({ tenantId: 'share', boardId: b.id, role: 'view', userId: 'Bo_B' });
    expect((await call('GET', '/auth/whoami', g.token)).body).toMatchObject({ boardId: b.id, role: 'view' });
    // the share token itself cannot open a socket, and a guest token cannot use member endpoints
    expect((await call('GET', '/boards', g.token)).status).toBe(403);
    expect((await call('POST', `/boards/${b.id}/share`, g.token, {})).status).toBe(403);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/${b.id}?token=${share.token}`);
    expect(await new Promise((res) => ws.on('close', res))).toBe(4401);
    expect((await call('POST', '/auth/guest', undefined, { share: 'junk', name: 'x' })).status).toBe(401);
    expect((await call('POST', '/auth/guest', undefined, { share: g.token, name: 'x' })).status).toBe(401);
  });

  it('a guest token does not open a different board', async () => {
    const { g } = await guest('edit');
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/other?token=${g.token}`);
    expect(await new Promise((res) => ws.on('close', res))).toBe(4403);
  });

  it('view guests see the board but their edits are dropped; edit guests can write', async () => {
    const view = await guest('view');
    const owner = openWs(view.b.id, view.t);
    await owner.opened(); await sleep(100);
    owner.doc.getMap('records').set('seed', 'from-owner');
    const v = openWs(view.b.id, view.g.token);
    await v.opened(); await sleep(300);
    expect(v.doc.getMap('records').get('seed')).toBe('from-owner'); // can read
    v.doc.getMap('records').set('evil', 'x'); // tries to write
    await sleep(300);
    expect(owner.doc.getMap('records').get('evil')).toBeUndefined();
    owner.doc.getMap('records').set('later', 'ok');
    await sleep(200);
    expect(v.doc.getMap('records').get('later')).toBe('ok'); // still receives live updates

    const edit = await guest('edit');
    const owner2 = openWs(edit.b.id, edit.t);
    const e = openWs(edit.b.id, edit.g.token);
    await Promise.all([owner2.opened(), e.opened()]); await sleep(200);
    e.doc.getMap('records').set('fromGuest', 1);
    await sleep(300);
    expect(owner2.doc.getMap('records').get('fromGuest')).toBe(1);
    owner.close(); v.close(); owner2.close(); e.close();
  });
});

/** Minimal y-websocket style client. */
function openWs(board: string, token: string) {
  const doc = new Y.Doc();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/${board}?token=${token}`);
  ws.binaryType = 'nodebuffer';
  doc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin === 'remote') return;
    const e = encoding.createEncoder(); encoding.writeVarUint(e, 0); syncProtocol.writeUpdate(e, u);
    if (ws.readyState === 1) ws.send(encoding.toUint8Array(e));
  });
  ws.on('message', (data: Buffer, isBinary: boolean) => {
    if (!isBinary) return;
    const dec = decoding.createDecoder(new Uint8Array(data));
    if (decoding.readVarUint(dec) !== 0) return;
    const e = encoding.createEncoder(); encoding.writeVarUint(e, 0);
    syncProtocol.readSyncMessage(dec, e, doc, 'remote');
    if (encoding.length(e) > 1) ws.send(encoding.toUint8Array(e));
  });
  ws.on('open', () => {
    const e = encoding.createEncoder(); encoding.writeVarUint(e, 0); syncProtocol.writeSyncStep1(e, doc);
    ws.send(encoding.toUint8Array(e));
  });
  return { doc, ws, opened: () => new Promise<void>((r) => ws.once('open', () => r())), close: () => ws.close() };
}
