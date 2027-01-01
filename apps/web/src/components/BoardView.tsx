import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Tldraw, createShapeId, useValue, type Editor, type TLShapeId } from 'tldraw';
import 'tldraw/tldraw.css';
import { getAssetUrlsByImport } from '@tldraw/assets/imports.vite';
import { getBoard, isGuest, updateBoard, type Session } from '../api';
import { useYjsStore } from '../useYjsStore';
import { TEMPLATES, templateById } from '../lib/templates';
import { download, fileSafe } from '../lib/util';
import type { Theme } from '../lib/theme';
import { customShapeUtils, CUSTOM_TYPES } from '../shapes';
import { Icon } from './Icons';
import { Avatars, Cursors, REACTIONS, sendReaction, usePresenceUsers, type PresenceUser } from './Presence';
import { ChatPanel, HistoryPanel, ShareDialog } from './Panels';
import { Inspector } from './Inspector';
import { CommandPalette, type Command } from './CommandPalette';
import { Modal } from './Modal';
import { toast } from './Toasts';

// Bundle tldraw's fonts and icons with the app instead of loading them from tldraw's CDN.
const assetUrls = getAssetUrlsByImport();

const SHORTCUTS: [string, string][] = [
  ['Ctrl / ⌘ + K', 'Command palette'], ['?', 'This list'], ['V', 'Select tool'], ['D', 'Draw'], ['R', 'Rectangle'], ['A', 'Arrow'], ['T', 'Text'], ['N', 'Sticky note'],
  ['Shift + 1', 'Zoom to fit'], ['Ctrl / ⌘ + Z', 'Undo'], ['Ctrl / ⌘ + D', 'Duplicate selection'], ['Esc', 'Close panels and dialogs'],
];

type PanelKind = 'chat' | 'history' | null;

export function BoardView({ session, boardId, theme, onToggleTheme, onBack }: {
  session: Session; boardId: string; theme: Theme; onToggleTheme: () => void; onBack: () => void;
}) {
  const guest = isGuest(session);
  const { store, collab, conn, pendingTemplate, clearTemplate } = useYjsStore(session, boardId);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [name, setName] = useState(guest ? 'Shared board' : 'Board');
  const [panel, setPanel] = useState<PanelKind>(null);
  const [share, setShare] = useState(false);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const [menu, setMenu] = useState<'export' | 'templates' | 'react' | null>(null);
  const [seenChat, setSeenChat] = useState(0);
  const [chatCount, setChatCount] = useState(0);
  const [following, setFollowing] = useState<string | null>(null);
  const readOnly = !!collab?.readOnly;
  const users = usePresenceUsers(collab);

  useEffect(() => {
    if (guest) return;
    getBoard(session, boardId).then((b) => setName(b.name)).catch(() => {});
  }, [session, boardId, guest]);

  // Chat unread badge.
  useEffect(() => {
    if (!collab) return;
    const on = () => setChatCount(collab.chat.length);
    on();
    collab.chat.observe(on);
    return () => collab.chat.unobserve(on);
  }, [collab]);

  useEffect(() => {
    if (!editor) return;
    editor.user.updateUserPreferences({ colorScheme: theme });
  }, [editor, theme]);

  useEffect(() => {
    if (editor && readOnly) editor.updateInstanceState({ isReadonly: true });
  }, [editor, readOnly]);

  /* ----- inserting things ----- */
  const center = useCallback(() => editor!.getViewportPageBounds().center, [editor]);

  const insert = useCallback((type: (typeof CUSTOM_TYPES)[number]) => {
    if (!editor || readOnly) return;
    const util = customShapeUtils.find((u) => u.type === type)!;
    const props = new util(editor).getDefaultProps() as { w: number; h: number };
    const c = center();
    const id = createShapeId();
    editor.createShape({ id, type, x: c.x - props.w / 2, y: c.y - props.h / 2, props } as never);
    editor.setSelectedShapes([id]);
  }, [editor, readOnly, center]);

  const insertTemplate = useCallback((id: string) => {
    const t = templateById(id);
    if (!editor || !t || readOnly) return;
    const c = center();
    const shapes = t.build(c.x - 300, c.y - 200);
    if (!shapes.length) return;
    editor.createShapes(shapes as never);
    editor.setSelectedShapes(shapes.map((s) => s.id as TLShapeId));
    editor.zoomToSelection({ animation: { duration: 300 } });
    editor.selectNone();
  }, [editor, readOnly, center]);

  // Apply the template chosen on the dashboard exactly once, even if this component re-renders first.
  const appliedTemplate = useRef(false);
  useEffect(() => {
    if (!editor || !pendingTemplate || appliedTemplate.current) return;
    appliedTemplate.current = true;
    insertTemplate(pendingTemplate);
    clearTemplate();
  }, [editor, pendingTemplate, insertTemplate, clearTemplate]);

  /* ----- export ----- */
  const exportIds = () => {
    if (!editor) return [];
    const sel = editor.getSelectedShapeIds();
    return sel.length ? sel : [...editor.getCurrentPageShapeIds()];
  };
  const exportImage = async (format: 'png' | 'svg') => {
    const ids = exportIds();
    if (!editor || !ids.length) { toast('Nothing to export yet', 'error'); return; }
    try {
      const { blob } = await editor.toImage(ids, { format, background: true, padding: 24, scale: 2, darkMode: theme === 'dark' });
      download(`${fileSafe(name)}.${format}`, blob);
    } catch (e) { toast(`Export failed: ${(e as Error).message}`, 'error'); }
  };
  const exportJson = () => {
    if (!collab) return;
    download(`${fileSafe(name)}.json`, new Blob([JSON.stringify({ app: 'dev-canvas', version: 1, name, records: collab.snapshot() }, null, 2)], { type: 'application/json' }));
  };

  /* ----- following a teammate ----- */
  const jumpTo = useCallback((u: PresenceUser) => {
    if (!editor || u.x === undefined || u.y === undefined) { toast(`${u.id} has no pointer on the canvas right now`); return; }
    editor.centerOnPoint({ x: u.x, y: u.y }, { animation: { duration: 250 } });
    setFollowing((f) => (f === u.id ? null : u.id));
  }, [editor]);
  const followed = users.find((u) => u.id === following);
  useEffect(() => {
    if (!editor || !followed || followed.x === undefined || followed.y === undefined) return;
    editor.centerOnPoint({ x: followed.x, y: followed.y });
  }, [editor, followed?.x, followed?.y]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!editor || !following) return;
    const stop = () => setFollowing(null);
    const el = editor.getContainer();
    el.addEventListener('wheel', stop, { passive: true });
    return () => el.removeEventListener('wheel', stop);
  }, [editor, following]);

  const react = (emoji: string) => {
    if (!editor || !collab) return;
    const p = editor.inputs.currentPagePoint;
    const inside = editor.getViewportPageBounds().containsPoint(p);
    sendReaction(collab, emoji, inside ? { x: p.x, y: p.y } : center());
  };

  /* ----- keyboard ----- */
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName) || (e.target as HTMLElement).isContentEditable;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((p) => !p); }
      else if (e.key === '?' && !typing) { setHelp(true); }
      else if (e.key === 'Escape') { setMenu(null); setPanel(null); }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('.popover, [data-popover-trigger]')) setMenu(null); };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menu]);

  const saveCheckpointQuick = async () => { setPanel('history'); };

  const commands: Command[] = useMemo(() => {
    const edit = !readOnly;
    const cs: Command[] = [
      ...(edit ? [
        { id: 'ins-code', title: 'Insert code block', icon: 'code', keywords: 'snippet syntax', run: () => insert('code-block') },
        { id: 'ins-mermaid', title: 'Insert Mermaid diagram', icon: 'diagram', keywords: 'flowchart sequence uml', run: () => insert('mermaid') },
        { id: 'ins-api', title: 'Insert API endpoint card', icon: 'api', keywords: 'rest http route', run: () => insert('api-endpoint') },
        { id: 'ins-table', title: 'Insert database table', icon: 'table', keywords: 'sql schema erd', run: () => insert('db-table') },
        ...TEMPLATES.filter((t) => t.id !== 'blank').map((t) => ({ id: `tpl-${t.id}`, title: `Template: ${t.name}`, icon: 'template', keywords: t.description, run: () => insertTemplate(t.id) })),
      ] : []),
      { id: 'fit', title: 'Zoom to fit everything', icon: 'grid', hint: 'Shift 1', run: () => editor?.zoomToFit({ animation: { duration: 250 } }) },
      { id: 'chat', title: 'Open chat', icon: 'chat', run: () => setPanel('chat') },
      { id: 'history', title: 'Open version history', icon: 'history', keywords: 'checkpoint restore', run: saveCheckpointQuick },
      ...(!guest ? [{ id: 'share', title: 'Share board', icon: 'share', keywords: 'invite link', run: () => setShare(true) }] : []),
      { id: 'png', title: 'Export as PNG', icon: 'download', keywords: 'image', run: () => void exportImage('png') },
      { id: 'svg', title: 'Export as SVG', icon: 'download', keywords: 'vector image', run: () => void exportImage('svg') },
      { id: 'json', title: 'Export as JSON', icon: 'download', keywords: 'backup data', run: exportJson },
      { id: 'theme', title: theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode', icon: theme === 'dark' ? 'sun' : 'moon', keywords: 'theme appearance', run: onToggleTheme },
      { id: 'help', title: 'Keyboard shortcuts', icon: 'keyboard', hint: '?', run: () => setHelp(true) },
      { id: 'back', title: guest ? 'Leave board' : 'Back to all boards', icon: 'back', run: onBack },
      ...REACTIONS.map((r) => ({ id: `react-${r}`, title: `React ${r}`, icon: 'smile', keywords: 'emoji', run: () => react(r) })),
    ];
    return cs;
  }, [readOnly, guest, theme, editor, collab, insert, insertTemplate, name]); // eslint-disable-line react-hooks/exhaustive-deps

  const selected = useValue('selected-shape', () => {
    const s = editor?.getOnlySelectedShape();
    return s && (CUSTOM_TYPES as readonly string[]).includes(s.type) ? s : null;
  }, [editor]);

  const components = useMemo(() => ({
    MenuPanel: null, HelpMenu: null, DebugMenu: null, SharePanel: null, TopPanel: null, PageMenu: null, MainMenu: null,
    InFrontOfTheCanvas: collab ? () => <Cursors collab={collab} /> : null,
  }), [collab]);

  if (store.status === 'error') {
    return <div className="fullpage"><div className="auth-card"><h2>Can’t open this board</h2><p className="muted">{store.error.message}</p><button className="btn btn-primary" onClick={onBack}>{guest ? 'Leave' : 'Back to boards'}</button></div></div>;
  }
  const loading = store.status !== 'synced-remote';
  const unread = Math.max(0, chatCount - seenChat);
  const pill = conn.status === 'offline' ? { cls: 'off', text: 'Offline, retrying…' } : conn.status === 'connecting' ? { cls: 'wait', text: 'Connecting…' }
    : conn.throttled !== null ? { cls: 'wait', text: `Catching up (${conn.throttled} queued)` } : { cls: 'ok', text: 'Live' };

  return (
    <div className="board" data-theme-root>
      <header className="topbar">
        <button className="icon-btn" onClick={onBack} aria-label={guest ? 'Leave board' : 'Back to boards'} title={guest ? 'Leave board' : 'All boards'}><Icon name="back" /></button>
        {guest || readOnly ? <h1 className="board-name static" data-testid="board-name">{name}</h1> : (
          <input className="board-name" value={name} aria-label="Board name" maxLength={80} data-testid="board-name"
            onChange={(e) => setName(e.target.value)}
            onBlur={() => { const v = name.trim(); if (!v) { void getBoard(session, boardId).then((b) => setName(b.name)); return; } void updateBoard(session, boardId, { name: v }).catch((e) => toast(e.message, 'error')); }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        )}
        <span className={`pill pill-${pill.cls}`} data-testid="conn-pill"><i />{pill.text}</span>
        {readOnly && <span className="pill pill-view"><Icon name="eye" size={14} /> View only</span>}
        <div className="grow" />
        {followed && <button className="pill pill-follow" onClick={() => setFollowing(null)}>Following {followed.id} <Icon name="x" size={12} /></button>}
        <Avatars users={users} following={following} onPick={jumpTo} />
        <div className="tb-group">
          <button className="icon-btn" onClick={() => setPalette(true)} title="Command palette (Ctrl+K)" aria-label="Command palette"><Icon name="command" /></button>
          <button className={`icon-btn ${panel === 'history' ? 'on' : ''}`} onClick={() => setPanel(panel === 'history' ? null : 'history')} title="Version history" aria-label="Version history"><Icon name="history" /></button>
          <button className={`icon-btn ${panel === 'chat' ? 'on' : ''}`} onClick={() => setPanel(panel === 'chat' ? null : 'chat')} title="Chat" aria-label="Chat">
            <Icon name="chat" />{unread > 0 && panel !== 'chat' && <b className="badge" data-testid="chat-badge">{unread}</b>}
          </button>
          <div className="rel">
            <button className="icon-btn" data-popover-trigger onClick={() => setMenu(menu === 'export' ? null : 'export')} title="Export" aria-label="Export"><Icon name="download" /></button>
            {menu === 'export' && (
              <div className="popover right" role="menu">
                <button role="menuitem" onClick={() => { setMenu(null); void exportImage('png'); }}>PNG image</button>
                <button role="menuitem" onClick={() => { setMenu(null); void exportImage('svg'); }}>SVG vector</button>
                <button role="menuitem" onClick={() => { setMenu(null); exportJson(); }}>JSON (re-importable)</button>
                <small className="muted">Exports the selection, or the whole board.</small>
              </div>
            )}
          </div>
          <button className="icon-btn" onClick={onToggleTheme} title="Toggle dark mode" aria-label="Toggle dark mode"><Icon name={theme === 'dark' ? 'sun' : 'moon'} /></button>
        </div>
        {!guest && <button className="btn btn-primary" onClick={() => setShare(true)}><Icon name="share" size={16} /> Share</button>}
      </header>

      <div className="stage">
        {loading && <div className="loading"><div className="spinner" /> Loading board…</div>}
        {!loading && (
          <Tldraw store={store.store} shapeUtils={customShapeUtils} assetUrls={assetUrls} components={components} inferDarkMode={false} onMount={(e) => { if (import.meta.env.DEV) (window as unknown as { __editor?: Editor }).__editor = e; setEditor(e); e.user.updateUserPreferences({ colorScheme: theme }); }} />
        )}

        {editor && !readOnly && (
          <div className="insert-bar" role="toolbar" aria-label="Insert developer shapes">
            <button onClick={() => insert('code-block')} title="Code block" aria-label="Insert code block" data-testid="insert-code"><Icon name="code" /><span>Code</span></button>
            <button onClick={() => insert('mermaid')} title="Mermaid diagram" aria-label="Insert Mermaid diagram" data-testid="insert-mermaid"><Icon name="diagram" /><span>Diagram</span></button>
            <button onClick={() => insert('api-endpoint')} title="API endpoint" aria-label="Insert API endpoint" data-testid="insert-api"><Icon name="api" /><span>API</span></button>
            <button onClick={() => insert('db-table')} title="Database table" aria-label="Insert database table" data-testid="insert-table"><Icon name="table" /><span>Table</span></button>
            <div className="rel">
              <button data-popover-trigger onClick={() => setMenu(menu === 'templates' ? null : 'templates')} title="Templates" aria-label="Templates" data-testid="insert-template"><Icon name="template" /><span>Templates</span></button>
              {menu === 'templates' && (
                <div className="popover left" role="menu">
                  {TEMPLATES.filter((t) => t.id !== 'blank').map((t) => (
                    <button key={t.id} role="menuitem" onClick={() => { setMenu(null); insertTemplate(t.id); }}><span className="tpl-emoji">{t.emoji}</span><span><b>{t.name}</b><small>{t.description}</small></span></button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {collab && (
          <div className="reaction-dock">
            <button className="icon-btn" data-popover-trigger onClick={() => setMenu(menu === 'react' ? null : 'react')} aria-label="Send a reaction" title="React"><Icon name="smile" /></button>
            {menu === 'react' && <div className="popover up">{REACTIONS.map((r) => <button key={r} className="emoji" onClick={() => { react(r); setMenu(null); }} aria-label={`React ${r}`}>{r}</button>)}</div>}
          </div>
        )}

        {editor && selected && !readOnly && !panel && <Inspector key={selected.id} editor={editor} shape={selected} onClose={() => editor.selectNone()} />}
        {collab && panel === 'chat' && <ChatPanel collab={collab} onClose={() => setPanel(null)} onSeen={setSeenChat} />}
        {collab && panel === 'history' && <HistoryPanel session={session} boardId={boardId} collab={collab} onClose={() => setPanel(null)} />}
      </div>

      {share && <ShareDialog session={session} boardId={boardId} onClose={() => setShare(false)} />}
      {palette && <CommandPalette commands={commands} onClose={() => setPalette(false)} />}
      {help && (
        <Modal title="Keyboard shortcuts" onClose={() => setHelp(false)}>
          <dl className="shortcuts">{SHORTCUTS.map(([k, d]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{d}</dd></div>)}</dl>
        </Modal>
      )}
    </div>
  );
}
