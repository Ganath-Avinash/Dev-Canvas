import { Tldraw } from 'tldraw';
import 'tldraw/tldraw.css';
import { useYjsStore } from './useYjsStore';
import { Cursors } from './Cursors';
import type { Session } from './api';

export function Board({ session, boardId, onBack }: { session: Session; boardId: string; onBack: () => void }) {
  const { store, collab } = useYjsStore(session, boardId);
  if (store.status === 'error') return <p style={{ padding: 24 }}>{store.error.message} <button onClick={onBack}>Back</button></p>;
  if (store.status !== 'synced-remote') return <p style={{ padding: 24 }}>Connecting…</p>;
  return (
    <div style={{ position: 'fixed', inset: 0 }}>
      <button onClick={onBack} style={{ position: 'absolute', zIndex: 1000, left: 8, top: 8 }}>← Boards</button>
      <Tldraw store={store.store} components={{ InFrontOfTheCanvas: collab ? () => <Cursors collab={collab} /> : null }} />
    </div>
  );
}
