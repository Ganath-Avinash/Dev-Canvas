import { useEffect, useState } from 'react';
import type { BoardInfo } from '@dev-canvas/shared';
import { createBoard, listBoards, login, type Session } from './api';
import { Board } from './Board';

export function App() {
  const [session, setSession] = useState<Session | null>(() => JSON.parse(sessionStorage.getItem('dc-session') ?? 'null'));
  const [boardId, setBoardId] = useState<string | null>(() => new URLSearchParams(location.search).get('board'));
  const [boards, setBoards] = useState<BoardInfo[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (session && !boardId) listBoards(session).then(setBoards).catch((e) => setError(e.message));
  }, [session, boardId]);

  const open = (id: string | null) => {
    setBoardId(id);
    history.replaceState(null, '', id ? `?board=${id}` : location.pathname);
  };

  if (!session) {
    return (
      <form style={{ padding: 32, display: 'grid', gap: 8, maxWidth: 320 }} onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        try {
          const s = await login(String(f.get('tenant')), String(f.get('user')));
          sessionStorage.setItem('dc-session', JSON.stringify(s));
          setSession(s);
        } catch (err) { setError((err as Error).message); }
      }}>
        <h2>Dev Canvas</h2>
        <input name="tenant" placeholder="Workspace (tenant), e.g. acme" required />
        <input name="user" placeholder="Your name" required />
        <button>Enter</button>
        {error && <p style={{ color: 'crimson' }}>{error}</p>}
      </form>
    );
  }
  if (boardId) return <Board session={session} boardId={boardId} onBack={() => open(null)} />;

  return (
    <div style={{ padding: 32, maxWidth: 480 }}>
      <h2>{session.tenantId} boards</h2>
      <ul>{boards.map((b) => <li key={b.id}><a href={`?board=${b.id}`} onClick={(e) => { e.preventDefault(); open(b.id); }}>{b.name}</a></li>)}</ul>
      <form onSubmit={async (e) => {
        e.preventDefault();
        const name = String(new FormData(e.currentTarget).get('name'));
        const b = await createBoard(session, name);
        open(b.id);
      }}>
        <input name="name" placeholder="New board name" required /> <button>Create</button>
      </form>
      {error && <p style={{ color: 'crimson' }}>{error}</p>}
      <p><button onClick={() => { sessionStorage.removeItem('dc-session'); setSession(null); }}>Sign out</button></p>
    </div>
  );
}
