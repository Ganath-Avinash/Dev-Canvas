import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { Redis } from 'ioredis';
import type { WebSocket } from 'ws';
import type { Store } from './store';

export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;
const KIND_DOC = 0;
const KIND_AWARENESS = 1;
const OPEN = 1;

export interface RoomHooks {
  instanceId: string;
  store: Store;
  pub?: Redis;
  sub?: Redis;
  persistDelayMs: number;
}

/** One live whiteboard. Holds the Yjs doc, awareness, local sockets, and the Redis relay. */
export class Room {
  readonly doc = new Y.Doc();
  readonly awareness = new awarenessProtocol.Awareness(this.doc);
  readonly conns = new Map<WebSocket, Set<number>>();
  private persistTimer: NodeJS.Timeout | null = null;
  private channel: string;

  constructor(readonly key: string, private h: RoomHooks) {
    this.channel = `dc:room:${key}`;
    this.awareness.setLocalState(null); // the server itself has no presence

    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeUpdate(enc, update);
      this.broadcast(encoding.toUint8Array(enc), origin as WebSocket | string);
      if (origin !== 'redis') this.relay(KIND_DOC, update);
      this.schedulePersist();
    });

    this.awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      const changed = added.concat(updated, removed);
      const upd = awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed);
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, upd);
      this.broadcast(encoding.toUint8Array(enc), origin as WebSocket | string);
      if (origin !== 'redis') this.relay(KIND_AWARENESS, upd);
      if (origin && typeof origin === 'object') {
        const ids = this.conns.get(origin as WebSocket);
        if (ids) { added.forEach((c) => ids.add(c)); removed.forEach((c) => ids.delete(c)); }
      }
    });
  }

  /** Load persisted state and join the cross-instance channel. Call once before serving. */
  async init() {
    const saved = await this.h.store.loadState(this.key);
    if (saved) Y.applyUpdate(this.doc, saved, 'store');
    if (this.h.sub) {
      await this.h.sub.subscribe(this.channel);
    }
  }

  /** Handle a message published by another gateway instance. */
  onRedis(buf: Buffer) {
    const dec = decoding.createDecoder(new Uint8Array(buf));
    const from = decoding.readVarString(dec);
    if (from === this.h.instanceId) return;
    const kind = decoding.readUint8(dec);
    const payload = decoding.readVarUint8Array(dec);
    if (kind === KIND_DOC) Y.applyUpdate(this.doc, payload, 'redis');
    else awarenessProtocol.applyAwarenessUpdate(this.awareness, payload, 'redis');
  }

  private relay(kind: number, payload: Uint8Array) {
    if (!this.h.pub) return;
    const enc = encoding.createEncoder();
    encoding.writeVarString(enc, this.h.instanceId);
    encoding.writeUint8(enc, kind);
    encoding.writeVarUint8Array(enc, payload);
    // A failed publish (Redis down, or closing) must not become an unhandled rejection that kills the process.
    this.h.pub.publish(this.channel, Buffer.from(encoding.toUint8Array(enc))).catch(() => {});
  }

  private broadcast(msg: Uint8Array, except: unknown) {
    for (const ws of this.conns.keys()) if (ws !== except && ws.readyState === OPEN) ws.send(msg);
  }

  private schedulePersist() {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flush();
    }, this.h.persistDelayMs);
  }

  private discarded = false;
  /** Drop the room without persisting, so a deleted board cannot be written back. */
  discard() {
    this.discarded = true;
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
  }

  async flush() {
    if (this.discarded) return;
    await this.h.store.saveState(this.key, Y.encodeStateAsUpdate(this.doc));
  }

  addConn(ws: WebSocket) {
    this.conns.set(ws, new Set());
    // Server-side sync step 1 so the client sends us what we lack, plus current awareness.
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, this.doc);
    ws.send(encoding.toUint8Array(enc));
    const states = this.awareness.getStates();
    if (states.size > 0) {
      const e2 = encoding.createEncoder();
      encoding.writeVarUint(e2, MSG_AWARENESS);
      encoding.writeVarUint8Array(e2, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [...states.keys()]));
      ws.send(encoding.toUint8Array(e2));
    }
  }

  /** Returns true when the room is now empty. */
  removeConn(ws: WebSocket): boolean {
    const ids = this.conns.get(ws);
    this.conns.delete(ws);
    if (ids?.size) awarenessProtocol.removeAwarenessStates(this.awareness, [...ids], null);
    return this.conns.size === 0;
  }

  /**
   * Apply one client message. Limiter decisions happen before this is called.
   * A read-only connection may ask for state (sync step 1) and send presence, but its
   * document writes (sync step 2 and updates) are dropped.
   */
  handle(ws: WebSocket, data: Uint8Array, readOnly = false) {
    const dec = decoding.createDecoder(data);
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      if (readOnly && decoding.peekVarUint(dec) !== 0) return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.readSyncMessage(dec, enc, this.doc, ws);
      if (encoding.length(enc) > 1) ws.send(encoding.toUint8Array(enc));
    } else if (type === MSG_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(dec), ws);
    }
  }

  /** Close every local socket, for example when the board is deleted. */
  closeAll(code: number, reason: string) {
    for (const ws of this.conns.keys()) ws.close(code, reason);
  }

  async destroy(persist = true) {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    if (persist) await this.flush();
    if (this.h.sub) await this.h.sub.unsubscribe(this.channel);
    this.awareness.destroy();
    this.doc.destroy();
  }
}

/** Classify a raw client message for the limiter without fully decoding it. */
export function classify(data: Uint8Array): 'doc-op' | 'presence' | 'control' {
  try {
    const type = decoding.readVarUint(decoding.createDecoder(data));
    if (type === MSG_AWARENESS) return 'presence';
    if (type === MSG_SYNC) return 'doc-op';
  } catch { /* fall through */ }
  return 'control';
}
