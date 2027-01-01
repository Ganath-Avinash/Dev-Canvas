import { useState } from 'react';
import { guestLogin, login, type Session } from '../api';
import { Icon } from './Icons';

function Brand() {
  return <div className="brand"><span className="brand-mark" /> Dev Canvas</div>;
}

export function SignIn({ onSession }: { onSession: (s: Session) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const last = localStorage.getItem('dc-last-tenant') ?? '';
  return (
    <main className="auth">
      <section className="auth-hero">
        <Brand />
        <h1>Think in diagrams.<br />Ship with your team.</h1>
        <p>A realtime whiteboard built for developers: code blocks, Mermaid diagrams, API cards and database tables on one shared canvas.</p>
        <ul>
          <li><Icon name="code" /> Syntax highlighted code blocks</li>
          <li><Icon name="diagram" /> Mermaid diagrams that render as you type</li>
          <li><Icon name="share" /> Share links, live cursors, chat and history</li>
        </ul>
      </section>
      <form className="auth-card" onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        setBusy(true); setError('');
        try {
          const tenant = String(f.get('tenant')).trim();
          const s = await login(tenant, String(f.get('user')).trim());
          localStorage.setItem('dc-last-tenant', tenant);
          onSession(s);
        } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
      }}>
        <h2>Sign in</h2>
        <p className="muted">Pick a workspace. Anyone using the same workspace name shares its boards.</p>
        <label>Workspace<input name="tenant" placeholder="acme" defaultValue={last} autoFocus={!last} required pattern="[A-Za-z0-9_\-]{1,64}" title="Letters, numbers, dash and underscore" /></label>
        <label>Your name<input name="user" placeholder="ana" autoFocus={!!last} required pattern="[A-Za-z0-9_\-]{1,64}" title="Letters, numbers, dash and underscore" /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Signing in…' : 'Enter workspace'}</button>
        <p className="muted small">Development login: there is no password yet.</p>
      </form>
    </main>
  );
}

export function GuestJoin({ share, boardId, onSession }: { share: string; boardId: string; onSession: (s: Session) => void }) {
  const [error, setError] = useState('');
  return (
    <main className="auth auth-single">
      <form className="auth-card" onSubmit={async (e) => {
        e.preventDefault();
        try { onSession(await guestLogin(share, String(new FormData(e.currentTarget).get('name')))); }
        catch (err) { setError((err as Error).message); }
      }}>
        <Brand />
        <h2>You have been invited to a board</h2>
        <p className="muted">Board <code>{boardId}</code>. Choose the name others will see next to your cursor.</p>
        <label>Your name<input name="name" placeholder="Bo" autoFocus required maxLength={32} /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn btn-primary">Join board</button>
      </form>
    </main>
  );
}
