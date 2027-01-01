import { useEffect, useRef, useState } from 'react';
import { useEditor, useValue } from 'tldraw';
import type { CollabHandle } from '../useYjsStore';
import { initials } from '../lib/util';

export interface PresenceUser { clientId: number; id: string; color: string; x?: number; y?: number; self: boolean; readOnly: boolean }
export const REACTIONS = ['👍', '❤️', '🎉', '👀', '🤔', '🚀'];

/** Everyone connected to the board, one entry per person (several tabs of one person collapse). */
export function usePresenceUsers(collab: CollabHandle | undefined): PresenceUser[] {
  const [users, setUsers] = useState<PresenceUser[]>([]);
  useEffect(() => {
    if (!collab) return;
    const aw = collab.provider.awareness;
    const read = () => {
      const byId = new Map<string, PresenceUser>();
      aw.getStates().forEach((s, clientId) => {
        if (!s.user) return;
        const self = clientId === aw.clientID;
        const prev = byId.get(s.user.id);
        if (prev && !self && prev.self) return;
        byId.set(s.user.id, { clientId, id: s.user.id, color: s.user.color, x: s.cursor?.x, y: s.cursor?.y, self, readOnly: !!s.user.readOnly });
      });
      setUsers([...byId.values()].sort((a, b) => Number(b.self) - Number(a.self) || a.id.localeCompare(b.id)));
    };
    read();
    aw.on('change', read);
    return () => aw.off('change', read);
  }, [collab]);
  return users;
}

export function Avatars({ users, following, onPick }: { users: PresenceUser[]; following: string | null; onPick: (u: PresenceUser) => void }) {
  const max = 5;
  return (
    <div className="avatars" aria-label={`${users.length} people here`}>
      {users.slice(0, max).map((u) => (
        <button key={u.id} className={`avatar ${following === u.id ? 'following' : ''}`} style={{ background: u.color }} disabled={u.self}
          title={u.self ? `${u.id} (you)` : `${u.id}: click to jump to their cursor`} onClick={() => onPick(u)} data-testid="avatar">
          {initials(u.id)}
        </button>
      ))}
      {users.length > max && <span className="avatar more">+{users.length - max}</span>}
    </div>
  );
}

interface Floating { key: string; emoji: string; x: number; y: number }

/** Renders other people's pointers, and emoji reactions floating up from whoever sent them. */
export function Cursors({ collab }: { collab: CollabHandle }) {
  const editor = useEditor();
  const users = usePresenceUsers(collab);
  const [floats, setFloats] = useState<Floating[]>([]);
  const seen = useRef(new Map<number, number>());
  useValue('camera', () => editor.getCamera(), [editor]);

  useEffect(() => {
    const aw = collab.provider.awareness;
    const onMove = () => {
      const p = editor.inputs.currentPagePoint;
      aw.setLocalStateField('cursor', { x: p.x, y: p.y });
    };
    const el = editor.getContainer();
    el.addEventListener('pointermove', onMove);
    const onLeave = () => aw.setLocalStateField('cursor', null);
    el.addEventListener('pointerleave', onLeave);

    const onChange = ({ added, updated }: { added: number[]; updated: number[] }) => {
      for (const id of [...added, ...updated]) {
        const r = aw.getStates().get(id)?.reaction as { emoji: string; ts: number; x: number; y: number } | undefined;
        if (!r || (seen.current.get(id) ?? 0) >= r.ts) continue;
        seen.current.set(id, r.ts);
        if (Date.now() - r.ts > 3000) continue; // stale state from before we joined
        const f = { key: `${id}-${r.ts}`, emoji: r.emoji, x: r.x, y: r.y };
        setFloats((xs) => [...xs, f]);
        setTimeout(() => setFloats((xs) => xs.filter((x) => x.key !== f.key)), 2200);
      }
    };
    aw.on('update', onChange);
    return () => { aw.off('update', onChange); el.removeEventListener('pointermove', onMove); el.removeEventListener('pointerleave', onLeave); };
  }, [editor, collab]);

  return (
    <>
      {users.filter((u) => !u.self && u.x !== undefined && u.y !== undefined).map((u) => {
        const v = editor.pageToViewport({ x: u.x!, y: u.y! });
        return (
          <div key={u.clientId} className="cursor" style={{ left: v.x, top: v.y }} data-testid="remote-cursor">
            <svg width="16" height="16" viewBox="0 0 16 16"><path d="M1 1l5 13 2-5 5-2z" fill={u.color} stroke="#fff" strokeWidth="1" /></svg>
            <span style={{ background: u.color }}>{u.id}</span>
          </div>
        );
      })}
      {floats.map((f) => {
        const v = editor.pageToViewport({ x: f.x, y: f.y });
        return <div key={f.key} className="reaction-float" style={{ left: v.x, top: v.y }} data-testid="reaction">{f.emoji}</div>;
      })}
    </>
  );
}

export function sendReaction(collab: CollabHandle, emoji: string, at: { x: number; y: number }) {
  collab.provider.awareness.setLocalStateField('reaction', { emoji, ts: Date.now(), x: at.x, y: at.y });
}
