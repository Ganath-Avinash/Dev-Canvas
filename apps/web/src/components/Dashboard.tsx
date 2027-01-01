import { useEffect, useMemo, useRef, useState } from 'react';
import type { BoardInfo } from '@dev-canvas/shared';
import { createBoard, deleteBoard, duplicateBoard, listBoards, updateBoard, type Session } from '../api';
import { initKey, type BoardInit } from '../useYjsStore';
import { TEMPLATES } from '../lib/templates';
import { timeAgo } from '../lib/util';
import type { Theme } from '../lib/theme';
import { Icon } from './Icons';
import { Modal } from './Modal';
import { toast } from './Toasts';

type Filter = 'all' | 'starred';
type Sort = 'recent' | 'name' | 'created';

/** Deterministic little pattern so each card is recognisable before it has a thumbnail. */
function Cover({ id }: { id: string }) {
  const h = [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const bits = (shift: number, mod: number) => (h >>> shift) % mod;
  const hue = h % 360;
  const dots = Array.from({ length: 7 }, (_, i) => ({ x: 14 + bits(i, 72), y: 12 + bits(i + 3, 56), r: 5 + bits(i + 5, 9) }));
  return (
    <svg viewBox="0 0 100 80" preserveAspectRatio="xMidYMid slice" className="cover" aria-hidden="true">
      <rect width="100" height="80" fill={`hsl(${hue} 70% 94%)`} className="cover-bg" style={{ ['--h' as string]: hue }} />
      {dots.map((d, i) => i < 6 && <line key={`l${i}`} x1={d.x} y1={d.y} x2={dots[i + 1].x} y2={dots[i + 1].y} stroke={`hsl(${hue} 50% 60%)`} strokeWidth="0.6" />)}
      {dots.map((d, i) => <rect key={i} x={d.x - d.r / 2} y={d.y - d.r / 3} width={d.r} height={d.r * 0.66} rx="1.5" fill={`hsl(${(hue + i * 24) % 360} 65% 62%)`} opacity="0.85" />)}
    </svg>
  );
}

export function Dashboard({ session, theme, onToggleTheme, onOpen, onSignOut }: {
  session: Session; theme: Theme; onToggleTheme: () => void; onOpen: (id: string) => void; onSignOut: () => void;
}) {
  const [boards, setBoards] = useState<BoardInfo[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('recent');
  const [menu, setMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<BoardInfo | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = () => listBoards(session).then(setBoards).catch((e) => setError(e.message));
  useEffect(() => { void refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menu]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (boards ?? []).filter((b) => (filter === 'all' || b.starred) && (!q || b.name.toLowerCase().includes(q)));
    const key = (b: BoardInfo) => (sort === 'created' ? b.createdAt : b.updatedAt ?? b.createdAt);
    return list.sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : key(b).localeCompare(key(a))));
  }, [boards, query, filter, sort]);

  const patch = async (id: string, p: { name?: string; starred?: boolean }) => {
    try {
      const b = await updateBoard(session, id, p);
      setBoards((xs) => xs?.map((x) => (x.id === id ? b : x)) ?? null);
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  const create = async (name: string, init?: BoardInit) => {
    const b = await createBoard(session, name);
    if (init) sessionStorage.setItem(initKey(b.id), JSON.stringify(init));
    onOpen(b.id);
  };

  const importFile = async (file: File) => {
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.records) || !data.records.every((r: { id?: unknown }) => typeof r?.id === 'string')) throw new Error('not a Dev Canvas export');
      await create(String(data.name ?? file.name.replace(/\.json$/i, '')).slice(0, 80) || 'Imported board', { type: 'records', records: data.records });
    } catch (e) { toast(`Could not import: ${(e as Error).message}`, 'error'); }
  };

  const starredCount = boards?.filter((b) => b.starred).length ?? 0;

  return (
    <div className="dash">
      <aside className="side">
        <div className="brand"><span className="brand-mark" /> Dev Canvas</div>
        <div className="ws-chip" title="Workspace"><span className="ws-dot">{session.tenantId[0].toUpperCase()}</span><div><b>{session.tenantId}</b><small>Workspace</small></div></div>
        <nav>
          <button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}><Icon name="grid" /> All boards <span className="count">{boards?.length ?? ''}</span></button>
          <button className={filter === 'starred' ? 'active' : ''} onClick={() => setFilter('starred')}><Icon name="star" /> Starred <span className="count">{boards ? starredCount : ''}</span></button>
        </nav>
        <div className="grow" />
        <button className="side-btn" onClick={onToggleTheme}><Icon name={theme === 'dark' ? 'sun' : 'moon'} /> {theme === 'dark' ? 'Light mode' : 'Dark mode'}</button>
        <div className="me"><span className="avatar" style={{ background: '#5c7cfa' }}>{session.userId.slice(0, 2).toUpperCase()}</span><span>{session.userId}</span>
          <button className="icon-btn" onClick={onSignOut} title="Sign out" aria-label="Sign out"><Icon name="logout" /></button></div>
      </aside>

      <main className="dash-main">
        <header className="dash-head">
          <div><h1>{filter === 'all' ? 'Boards' : 'Starred boards'}</h1><p className="muted">{boards ? `${boards.length} in ${session.tenantId}` : 'Loading…'}</p></div>
          <div className="dash-actions">
            <label className="search"><Icon name="search" size={16} /><input placeholder="Search boards" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search boards" /></label>
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort boards">
              <option value="recent">Recently edited</option><option value="created">Newest</option><option value="name">Name</option>
            </select>
            <button className="btn" onClick={() => fileRef.current?.click()}><Icon name="upload" size={16} /> Import</button>
            <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ''; }} />
            <button className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} /> New board</button>
          </div>
        </header>

        {error && <p className="form-error">{error}</p>}
        {boards && shown.length === 0 && (
          <div className="empty">
            <div className="empty-art"><Icon name="diagram" size={40} /></div>
            <h3>{boards.length === 0 ? 'No boards yet' : 'Nothing matches'}</h3>
            <p className="muted">{boards.length === 0 ? 'Start from a template or a blank canvas.' : 'Try a different search or filter.'}</p>
            {boards.length === 0 && <button className="btn btn-primary" onClick={() => setCreating(true)}>Create your first board</button>}
          </div>
        )}

        <div className="cards">
          {shown.map((b) => (
            <article key={b.id} className="card" data-testid="board-card">
              <button className="card-open" onClick={() => onOpen(b.id)} aria-label={`Open ${b.name}`}><Cover id={b.id} /></button>
              <div className="card-body">
                {renaming === b.id ? (
                  <input className="inline-input" autoFocus defaultValue={b.name} maxLength={80}
                    onBlur={(e) => { const v = e.target.value.trim(); setRenaming(null); if (v && v !== b.name) void patch(b.id, { name: v }); }}
                    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setRenaming(null); }} />
                ) : (
                  <button className="card-title" onClick={() => onOpen(b.id)}>{b.name}</button>
                )}
                <small className="muted">Edited {timeAgo(b.updatedAt ?? b.createdAt)}</small>
              </div>
              <button className={`star ${b.starred ? 'on' : ''}`} onClick={() => patch(b.id, { starred: !b.starred })} aria-label={b.starred ? 'Remove star' : 'Star board'} aria-pressed={!!b.starred}><Icon name="star" size={16} fill={!!b.starred} /></button>
              <button className="icon-btn card-menu" onClick={(e) => { e.stopPropagation(); setMenu(menu === b.id ? null : b.id); }} aria-label="Board actions"><Icon name="more" /></button>
              {menu === b.id && (
                <div className="menu" role="menu" onClick={(e) => e.stopPropagation()}>
                  <button role="menuitem" onClick={() => { setMenu(null); setRenaming(b.id); }}><Icon name="edit" size={16} /> Rename</button>
                  <button role="menuitem" onClick={async () => { setMenu(null); try { const c = await duplicateBoard(session, b.id); setBoards((xs) => [...(xs ?? []), c]); toast('Board duplicated', 'success'); } catch (e) { toast((e as Error).message, 'error'); } }}><Icon name="copy" size={16} /> Duplicate</button>
                  <button role="menuitem" className="danger" onClick={() => { setMenu(null); setDeleting(b); }}><Icon name="trash" size={16} /> Delete</button>
                </div>
              )}
            </article>
          ))}
        </div>
      </main>

      {creating && <NewBoard onClose={() => setCreating(false)} onCreate={create} />}
      {deleting && (
        <Modal title="Delete board?" onClose={() => setDeleting(null)}>
          <p>“{deleting.name}” and its version history will be removed for everyone in {session.tenantId}. This cannot be undone.</p>
          <footer className="modal-actions">
            <button className="btn" onClick={() => setDeleting(null)}>Cancel</button>
            <button className="btn btn-danger" onClick={async () => {
              const b = deleting; setDeleting(null);
              try { await deleteBoard(session, b.id); setBoards((xs) => xs?.filter((x) => x.id !== b.id) ?? null); toast('Board deleted', 'success'); } catch (e) { toast((e as Error).message, 'error'); }
            }}>Delete board</button>
          </footer>
        </Modal>
      )}
    </div>
  );
}

function NewBoard({ onClose, onCreate }: { onClose: () => void; onCreate: (name: string, init?: BoardInit) => Promise<void> }) {
  const [tpl, setTpl] = useState('blank');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const t = TEMPLATES.find((x) => x.id === tpl)!;
  return (
    <Modal title="New board" onClose={onClose} wide>
      <form onSubmit={async (e) => {
        e.preventDefault(); setBusy(true);
        try { await onCreate(name.trim() || (tpl === 'blank' ? 'Untitled board' : t.name), tpl === 'blank' ? undefined : { type: 'template', id: tpl }); }
        catch (err) { toast((err as Error).message, 'error'); setBusy(false); }
      }}>
        <label>Name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={tpl === 'blank' ? 'Untitled board' : t.name} maxLength={80} /></label>
        <div className="tpl-grid" role="radiogroup" aria-label="Template">
          {TEMPLATES.map((x) => (
            <button type="button" key={x.id} role="radio" aria-checked={x.id === tpl} className={`tpl ${x.id === tpl ? 'on' : ''}`} onClick={() => setTpl(x.id)}>
              <span className="tpl-emoji">{x.emoji}</span><b>{x.name}</b><small>{x.description}</small>
            </button>
          ))}
        </div>
        <footer className="modal-actions"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Create board'}</button></footer>
      </form>
    </Modal>
  );
}
