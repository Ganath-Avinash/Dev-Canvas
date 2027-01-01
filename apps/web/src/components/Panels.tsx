import { useEffect, useRef, useState } from 'react';
import type { VersionInfo } from '@dev-canvas/shared';
import { createShare, deleteVersion, getVersion, listVersions, saveVersion, type Session } from '../api';
import type { ChatMessage, CollabHandle } from '../useYjsStore';
import { timeAgo, initials } from '../lib/util';
import { Icon } from './Icons';
import { Modal } from './Modal';
import { toast } from './Toasts';
import type { TLRecord } from 'tldraw';

/* ---------- chat ---------- */
export function ChatPanel({ collab, onClose, onSeen }: { collab: CollabHandle; onClose: () => void; onSeen: (n: number) => void }) {
  const [msgs, setMsgs] = useState<ChatMessage[]>(() => collab.chat.toArray());
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = () => setMsgs(collab.chat.toArray());
    collab.chat.observe(on);
    return () => collab.chat.unobserve(on);
  }, [collab]);
  useEffect(() => { onSeen(msgs.length); end.current?.scrollIntoView({ block: 'end' }); }, [msgs.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = () => {
    const t = text.trim().slice(0, 1000);
    if (!t) return;
    collab.chat.push([{ id: crypto.randomUUID(), user: collab.userId, color: collab.color, text: t, ts: Date.now() }]);
    setText('');
  };
  return (
    <aside className="panel" aria-label="Board chat">
      <header><h3>Chat</h3><button className="icon-btn" onClick={onClose} aria-label="Close chat"><Icon name="x" /></button></header>
      <div className="chat-list" data-testid="chat-list">
        {msgs.length === 0 && <p className="muted center">No messages yet. Say hi to your team.</p>}
        {msgs.map((m) => (
          <div key={m.id} className={`chat-msg ${m.user === collab.userId ? 'mine' : ''}`}>
            <span className="avatar sm" style={{ background: m.color }}>{initials(m.user)}</span>
            <div><b>{m.user}</b> <small className="muted">{new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small><p>{m.text}</p></div>
          </div>
        ))}
        <div ref={end} />
      </div>
      {collab.readOnly ? <p className="muted center pad">Viewers cannot post messages.</p> : (
        <form className="chat-form" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Message the board" aria-label="Message" maxLength={1000} />
          <button className="btn btn-primary" disabled={!text.trim()}>Send</button>
        </form>
      )}
    </aside>
  );
}

/* ---------- version history ---------- */
export function HistoryPanel({ session, boardId, collab, onClose }: { session: Session; boardId: string; collab: CollabHandle; onClose: () => void }) {
  const [versions, setVersions] = useState<VersionInfo[] | null>(null);
  const [label, setLabel] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => listVersions(session, boardId).then(setVersions).catch((e) => toast(e.message, 'error'));
  useEffect(() => { void load(); }, [boardId]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (name: string) => {
    setBusy(true);
    try { await saveVersion(session, boardId, name, collab.snapshot()); await load(); return true; }
    catch (e) { toast((e as Error).message, 'error'); return false; } finally { setBusy(false); }
  };
  const restore = async (v: VersionInfo) => {
    setBusy(true);
    try {
      const full = await getVersion(session, boardId, v.id);
      // Keep a way back: checkpoint the current state before replacing it.
      await saveVersion(session, boardId, `Before restoring “${v.label}”`, collab.snapshot());
      collab.restore(full.records as TLRecord[]);
      setConfirm(null);
      toast(`Restored “${v.label}”`, 'success');
      await load();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  return (
    <aside className="panel" aria-label="Version history">
      <header><h3>Version history</h3><button className="icon-btn" onClick={onClose} aria-label="Close history"><Icon name="x" /></button></header>
      {!collab.readOnly && (
        <form className="chat-form" onSubmit={async (e) => { e.preventDefault(); if (await save(label.trim())) { setLabel(''); toast('Checkpoint saved', 'success'); } }}>
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name this checkpoint (optional)" aria-label="Checkpoint name" maxLength={80} />
          <button className="btn btn-primary" disabled={busy}>Save</button>
        </form>
      )}
      <div className="version-list" data-testid="version-list">
        {versions === null && <p className="muted center">Loading…</p>}
        {versions?.length === 0 && <p className="muted center pad">No checkpoints yet. Save one before a big change.</p>}
        {versions?.map((v) => (
          <div key={v.id} className="version" data-testid="version">
            <div><b>{v.label}</b><small className="muted">{v.author} · {timeAgo(v.createdAt)} · {v.size} records</small></div>
            {!collab.readOnly && (confirm === v.id ? (
              <div className="version-confirm">
                <small>Replace the board for everyone? Your current state is saved first.</small>
                <span><button className="btn btn-danger sm" disabled={busy} onClick={() => restore(v)}>Restore</button> <button className="btn sm" onClick={() => setConfirm(null)}>Cancel</button></span>
              </div>
            ) : (
              <span className="row-actions">
                <button className="btn sm" onClick={() => setConfirm(v.id)}>Restore</button>
                <button className="icon-btn" aria-label="Delete checkpoint" onClick={async () => { await deleteVersion(session, boardId, v.id); void load(); }}><Icon name="trash" size={15} /></button>
              </span>
            ))}
          </div>
        ))}
      </div>
    </aside>
  );
}

/* ---------- share ---------- */
export function ShareDialog({ session, boardId, onClose }: { session: Session; boardId: string; onClose: () => void }) {
  const [role, setRole] = useState<'view' | 'edit'>('view');
  const [link, setLink] = useState('');
  const [expires, setExpires] = useState('');
  const teamLink = `${location.origin}${location.pathname}?board=${boardId}`;
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); toast('Link copied', 'success'); } catch { toast('Copy failed, select the link and copy it by hand', 'error'); } };
  return (
    <Modal title="Share board" onClose={onClose}>
      <section className="share-block">
        <h4>People in {session.tenantId}</h4>
        <p className="muted small">Anyone signed in to this workspace can open this link.</p>
        <div className="copy-row"><input readOnly value={teamLink} onFocus={(e) => e.target.select()} aria-label="Workspace link" /><button className="btn" onClick={() => copy(teamLink)}><Icon name="copy" size={16} /> Copy</button></div>
      </section>
      <section className="share-block">
        <h4>Invite someone outside the workspace</h4>
        <p className="muted small">They only see this board, and only what you allow. The link works for 7 days.</p>
        <div className="seg" role="radiogroup" aria-label="Access">
          <button role="radio" aria-checked={role === 'view'} className={role === 'view' ? 'on' : ''} onClick={() => { setRole('view'); setLink(''); }}><Icon name="eye" size={16} /> Can view</button>
          <button role="radio" aria-checked={role === 'edit'} className={role === 'edit' ? 'on' : ''} onClick={() => { setRole('edit'); setLink(''); }}><Icon name="edit" size={16} /> Can edit</button>
        </div>
        {link ? (
          <>
            <div className="copy-row"><input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Guest link" data-testid="guest-link" /><button className="btn" onClick={() => copy(link)}><Icon name="copy" size={16} /> Copy</button></div>
            <p className="muted small">Expires {new Date(expires).toLocaleString()}.</p>
          </>
        ) : (
          <button className="btn btn-primary" onClick={async () => {
            try {
              const r = await createShare(session, boardId, role);
              setLink(`${location.origin}${location.pathname}?board=${boardId}&share=${encodeURIComponent(r.token)}`); setExpires(r.expiresAt);
            } catch (e) { toast((e as Error).message, 'error'); }
          }}>Create {role === 'view' ? 'view-only' : 'edit'} link</button>
        )}
      </section>
    </Modal>
  );
}
