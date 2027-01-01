import { useEffect, useState } from 'react';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { createTLStore, defaultShapeUtils, defaultBindingUtils, type TLRecord, type TLStoreWithStatus } from 'tldraw';
import { wsBase, type Session } from './api';

const COLORS = ['#e03131', '#1971c2', '#2f9e44', '#f08c00', '#9c36b5', '#0c8599'];
const colorFor = (s: string) => COLORS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];

export interface CollabHandle { provider: WebsocketProvider; userId: string; color: string }

/**
 * Binds a tldraw store to a Yjs map. Each tldraw record is one map entry, so
 * concurrent edits to different shapes merge cleanly. Last writer wins per record,
 * which is enough for Phase 1. Finer-grained merging is a later improvement.
 */
export function useYjsStore(session: Session, boardId: string) {
  const [state, setState] = useState<{ store: TLStoreWithStatus; collab?: CollabHandle }>({ store: { status: 'loading' } });

  useEffect(() => {
    const store = createTLStore({ shapeUtils: defaultShapeUtils, bindingUtils: defaultBindingUtils });
    const doc = new Y.Doc();
    const records = doc.getMap<TLRecord>('records');
    const provider = new WebsocketProvider(wsBase(), boardId, doc, { params: { token: session.token } });
    const color = colorFor(session.userId);
    provider.awareness.setLocalStateField('user', { id: session.userId, color });
    const cleanups: Array<() => void> = [];
    let synced = false;

    const onStatus = ({ status }: { status: string }) => {
      if (status === 'disconnected' && !synced) setState({ store: { status: 'error', error: new Error('Cannot reach the gateway') } });
    };
    provider.on('status', onStatus);

    const onSync = (isSynced: boolean) => {
      if (!isSynced || synced) return;
      synced = true;
      // Seed from the server copy, or seed the server from the fresh store.
      if (records.size > 0) {
        store.mergeRemoteChanges(() => store.put([...records.values()]));
      } else {
        doc.transact(() => store.allRecords().forEach((r) => records.set(r.id, r)), 'local');
      }

      cleanups.push(store.listen(({ changes }) => {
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

      setState({ store: { status: 'synced-remote', connectionStatus: 'online', store }, collab: { provider, userId: session.userId, color } });
    };
    provider.on('sync', onSync);

    return () => {
      cleanups.forEach((c) => c());
      provider.off('status', onStatus);
      provider.destroy();
      doc.destroy();
      store.dispose();
      setState({ store: { status: 'loading' } });
    };
  }, [session.token, session.userId, boardId]);

  return state;
}
