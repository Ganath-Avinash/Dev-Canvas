import { useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { createTLStore, defaultShapeUtils, defaultBindingUtils, type TLRecord, type TLStoreWithStatus } from 'tldraw';
import { wsBase, type Session } from './api';
import { customShapeUtils } from './shapes';
import { colorFor } from './lib/util';

export interface ChatMessage { id: string; user: string; color: string; text: string; ts: number }
export type ConnStatus = 'connecting' | 'connected' | 'offline';
export interface Conn { status: ConnStatus; throttled: number | null }

export interface CollabHandle {
  provider: WebsocketProvider;
  doc: Y.Doc;
  userId: string;
  color: string;
  readOnly: boolean;
  chat: Y.Array<ChatMessage>;
  /** Every document record, for checkpoints and JSON export. */
  snapshot(): TLRecord[];
  /** Replace the whole board with these records. Everyone connected sees it. */
  restore(records: TLRecord[]): void;
}

/** What to put on a brand-new board, stored by the dashboard just before opening it. */
export type BoardInit = { type: 'records'; records: TLRecord[] } | { type: 'template'; id: string };
export const initKey = (boardId: string) => `dc-init:${boardId}`;

/**
 * Binds a tldraw store to a Yjs map. Each tldraw record is one map entry, so
 * concurrent edits to different shapes merge cleanly. Last writer wins per record.
 * The gateway tells a rate-limited client with a JSON text frame; a wrapper around
 * the WebSocket keeps that frame away from y-websocket, which only expects binary.
 */
export function useYjsStore(session: Session, boardId: string) {
  const [state, setState] = useState<{ store: TLStoreWithStatus; collab?: CollabHandle }>({ store: { status: 'loading' } });
  const [conn, setConn] = useState<Conn>({ status: 'connecting', throttled: null });
  const [pendingTemplate, setPendingTemplate] = useState<string | null>(null);
  const throttleTimer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    const store = createTLStore({ shapeUtils: [...defaultShapeUtils, ...customShapeUtils], bindingUtils: defaultBindingUtils });
    const doc = new Y.Doc();
    const records = doc.getMap<TLRecord>('records');
    const chat = doc.getArray<ChatMessage>('chat');

    const onText = (raw: string) => {
      try {
        const m = JSON.parse(raw);
        if (m.type === 'rate-limited') {
          setConn((c) => ({ ...c, throttled: m.queued ?? 1 }));
          clearTimeout(throttleTimer.current);
          throttleTimer.current = setTimeout(() => setConn((c) => ({ ...c, throttled: null })), 2500);
        }
      } catch { /* ignore */ }
    };
    class GatewaySocket extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        const native = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage')!;
        let handler: ((ev: MessageEvent) => unknown) | null = null;
        Object.defineProperty(this, 'onmessage', {
          configurable: true,
          get: () => handler,
          set: (h: ((ev: MessageEvent) => unknown) | null) => {
            handler = h;
            native.set!.call(this, h && ((ev: MessageEvent) => { if (typeof ev.data === 'string') onText(ev.data); else h(ev); }));
          },
        });
      }
    }

    const provider = new WebsocketProvider(wsBase(), boardId, doc, { params: { token: session.token }, WebSocketPolyfill: GatewaySocket as unknown as typeof WebSocket });
    const color = colorFor(session.userId);
    const readOnly = session.role === 'view';
    provider.awareness.setLocalStateField('user', { id: session.userId, color, readOnly });
    const cleanups: Array<() => void> = [];
    let synced = false;

    const onStatus = ({ status }: { status: string }) => {
      setConn((c) => ({ ...c, status: status === 'connected' ? 'connected' : status === 'connecting' ? 'connecting' : 'offline' }));
      if (status === 'disconnected' && !synced) setState({ store: { status: 'error', error: new Error('Cannot reach the gateway. Check that it is running, then try again.') } });
    };
    provider.on('status', onStatus);
    // Closing with 4404 means the board was deleted, 4401/4403 mean the token is not valid for it.
    provider.on('connection-close', (ev: CloseEvent | null) => {
      if (ev && (ev.code === 4404 || ev.code === 4401 || ev.code === 4403)) {
        provider.shouldConnect = false;
        setState({ store: { status: 'error', error: new Error(ev.code === 4404 ? 'This board was deleted.' : 'You do not have access to this board.') } });
      }
    });

    const handle: CollabHandle = {
      provider, doc, userId: session.userId, color, readOnly, chat,
      snapshot: () => [...records.values()],
      restore: (next) => {
        const keep = new Set(next.map((r) => r.id as string));
        doc.transact(() => {
          [...records.keys()].forEach((k) => { if (!keep.has(k)) records.delete(k); });
          next.forEach((r) => records.set(r.id, r));
        }, 'restore');
      },
    };

    const onSync = (isSynced: boolean) => {
      if (!isSynced || synced) return;
      synced = true;
      let init: BoardInit | null = null;
      try { init = JSON.parse(sessionStorage.getItem(initKey(boardId)) ?? 'null'); } catch { /* ignore */ }
      if (init) sessionStorage.removeItem(initKey(boardId));
      if (records.size > 0) {
        store.mergeRemoteChanges(() => store.put([...records.values()]));
      } else {
        const seed = init?.type === 'records' ? init.records : store.allRecords();
        doc.transact(() => seed.forEach((r) => records.set(r.id, r)), 'local');
        if (init?.type === 'records') store.mergeRemoteChanges(() => store.put(seed));
        else if (init?.type === 'template') setPendingTemplate(init.id);
      }

      cleanups.push(store.listen(({ changes }) => {
        if (readOnly) return;
        doc.transact(() => {
          Object.values(changes.added).forEach((r) => records.set(r.id, r));
          Object.values(changes.updated).forEach(([, to]) => records.set(to.id, to));
          Object.values(changes.removed).forEach((r) => records.delete(r.id));
        }, 'local');
      }, { source: 'user', scope: 'document' }));

      const observer = (events: Y.YMapEvent<TLRecord>, txn: Y.Transaction) => {
        if (txn.origin === 'local') return;
        const toPut: TLRecord[] = [];
        const toRemove: TLRecord['id'][] = [];
        events.changes.keys.forEach((change, id) => {
          if (change.action === 'delete') toRemove.push(id as TLRecord['id']);
          else { const r = records.get(id); if (r) toPut.push(r); }
        });
        store.mergeRemoteChanges(() => { if (toRemove.length) store.remove(toRemove); if (toPut.length) store.put(toPut); });
      };
      records.observe(observer);
      cleanups.push(() => records.unobserve(observer));

      setState({ store: { status: 'synced-remote', connectionStatus: 'online', store }, collab: handle });
    };
    provider.on('sync', onSync);

    return () => {
      clearTimeout(throttleTimer.current);
      cleanups.forEach((c) => c());
      provider.off('status', onStatus);
      provider.destroy();
      doc.destroy();
      store.dispose();
      setState({ store: { status: 'loading' } });
      setConn({ status: 'connecting', throttled: null });
    };
  }, [session.token, session.userId, session.role, boardId]);

  return { ...state, conn, pendingTemplate, clearTemplate: () => setPendingTemplate(null) };
}
