import { useState } from 'react';
import { isGuest, type Session } from './api';
import { BoardView } from './components/BoardView';
import { Dashboard } from './components/Dashboard';
import { GuestJoin, SignIn } from './components/SignIn';
import { Toasts } from './components/Toasts';
import { useTheme } from './lib/theme';

const loadSession = (): Session | null => { try { return JSON.parse(sessionStorage.getItem('dc-session') ?? 'null'); } catch { return null; } };

export function App() {
  const [theme, toggleTheme] = useTheme();
  const [session, setSession] = useState<Session | null>(loadSession);
  const params = new URLSearchParams(location.search);
  const [boardId, setBoardId] = useState<string | null>(params.get('board'));
  const share = params.get('share');

  const start = (s: Session) => {
    sessionStorage.setItem('dc-session', JSON.stringify(s));
    setSession(s);
    if (s.boardId) { setBoardId(s.boardId); history.replaceState(null, '', `?board=${s.boardId}`); }
  };
  const signOut = () => { sessionStorage.removeItem('dc-session'); setSession(null); setBoardId(null); history.replaceState(null, '', location.pathname); };
  const open = (id: string | null) => { setBoardId(id); history.replaceState(null, '', id ? `?board=${id}` : location.pathname); };

  let page;
  if (!session) {
    page = share && boardId ? <GuestJoin share={share} boardId={boardId} onSession={start} /> : <SignIn onSession={start} />;
  } else if (boardId || isGuest(session)) {
    page = <BoardView session={session} boardId={(isGuest(session) ? session.boardId : boardId)!} theme={theme} onToggleTheme={toggleTheme} onBack={() => (isGuest(session) ? signOut() : open(null))} />;
  } else {
    page = <Dashboard session={session} theme={theme} onToggleTheme={toggleTheme} onOpen={open} onSignOut={signOut} />;
  }
  return <>{page}<Toasts /></>;
}
