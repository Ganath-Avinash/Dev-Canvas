import { useEffect, useRef, useState } from 'react';
import type { Editor, TLShape } from 'tldraw';
import { LANGUAGES, METHODS } from '../shapes';
import { Icon } from './Icons';

type Props = Record<string, unknown>;

/** A text field that keeps typing snappy: it commits to the shared document after a short pause. */
function Field({ label, value, onCommit, multiline, rows = 6, mono }: { label: string; value: string; onCommit: (v: string) => void; multiline?: boolean; rows?: number; mono?: boolean }) {
  const [v, setV] = useState(value);
  const el = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => { if (document.activeElement !== el.current) setV(value); }, [value]);
  const change = (next: string) => {
    setV(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onCommit(next), 250);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const common = { value: v, onChange: (e: { target: { value: string } }) => change(e.target.value), onBlur: () => { clearTimeout(timer.current); if (v !== value) onCommit(v); }, 'aria-label': label, spellCheck: false };
  return (
    <label className="field">{label}
      {multiline ? <textarea ref={el} rows={rows} className={mono ? 'mono' : ''} {...common} /> : <input ref={el} {...common} />}
    </label>
  );
}

const TITLES: Record<string, string> = { 'code-block': 'Code block', mermaid: 'Mermaid diagram', 'api-endpoint': 'API endpoint', 'db-table': 'Database table' };

export function Inspector({ editor, shape, onClose }: { editor: Editor; shape: TLShape; onClose: () => void }) {
  const p = shape.props as unknown as Props;
  const set = (patch: Props) => editor.updateShapes([{ id: shape.id, type: shape.type, props: patch } as never]);
  const str = (k: string) => String(p[k] ?? '');
  return (
    <aside className="inspector" aria-label="Shape properties" data-testid="inspector">
      <header><h3>{TITLES[shape.type]}</h3><button className="icon-btn" onClick={onClose} aria-label="Close properties"><Icon name="x" /></button></header>
      {shape.type === 'code-block' && (<>
        <Field label="File name" value={str('title')} onCommit={(v) => set({ title: v })} />
        <label className="field">Language
          <select value={str('lang')} onChange={(e) => set({ lang: e.target.value })}>{LANGUAGES.map((l) => <option key={l}>{l}</option>)}</select>
        </label>
        <Field label="Code" value={str('code')} onCommit={(v) => set({ code: v })} multiline rows={12} mono />
      </>)}
      {shape.type === 'mermaid' && (<>
        <Field label="Title" value={str('title')} onCommit={(v) => set({ title: v })} />
        <Field label="Mermaid source" value={str('source')} onCommit={(v) => set({ source: v })} multiline rows={12} mono />
        <p className="muted small">Flowcharts, sequence, class, state and ER diagrams all work. <a href="https://mermaid.js.org/intro/syntax-reference.html" target="_blank" rel="noreferrer">Syntax</a></p>
      </>)}
      {shape.type === 'api-endpoint' && (<>
        <div className="field-row">
          <label className="field">Method<select value={str('method')} onChange={(e) => set({ method: e.target.value })}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></label>
          <label className="field check"><input type="checkbox" checked={!!p.auth} onChange={(e) => set({ auth: e.target.checked })} /> Requires auth</label>
        </div>
        <Field label="Path" value={str('path')} onCommit={(v) => set({ path: v })} />
        <Field label="Summary" value={str('summary')} onCommit={(v) => set({ summary: v })} />
        <Field label="Request" value={str('request')} onCommit={(v) => set({ request: v })} multiline rows={3} mono />
        <Field label="Response" value={str('response')} onCommit={(v) => set({ response: v })} multiline rows={3} mono />
      </>)}
      {shape.type === 'db-table' && (<>
        <Field label="Table name" value={str('name')} onCommit={(v) => set({ name: v })} />
        <Field label="Columns" value={str('columns')} onCommit={(v) => set({ columns: v })} multiline rows={9} mono />
        <p className="muted small">One column per line: <code>name type pk</code>. Use <code>pk</code> or <code>fk</code> to show a key.</p>
      </>)}
    </aside>
  );
}
