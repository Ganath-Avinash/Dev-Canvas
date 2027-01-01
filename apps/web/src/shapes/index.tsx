import { BaseBoxShapeUtil, HTMLContainer, T, resizeBox, type RecordProps, type TLBaseShape, type TLResizeInfo } from 'tldraw';
import { useEffect, useState } from 'react';
import { tokenize, LANGUAGES } from '../lib/highlight';

/* ---------- code block ---------- */
export type CodeShape = TLBaseShape<'code-block', { w: number; h: number; title: string; lang: string; code: string }>;

export class CodeBlockUtil extends BaseBoxShapeUtil<CodeShape> {
  static override type = 'code-block' as const;
  static override props: RecordProps<CodeShape> = { w: T.number, h: T.number, title: T.string, lang: T.string, code: T.string };
  getDefaultProps(): CodeShape['props'] {
    return { w: 460, h: 260, title: 'snippet.ts', lang: 'typescript', code: "export function greet(name: string) {\n  return `Hello, ${name}!`;\n}\n\nconsole.log(greet('canvas'));" };
  }
  override onResize(shape: CodeShape, info: TLResizeInfo<CodeShape>) { return resizeBox(shape, info); }
  component(shape: CodeShape) {
    const { w, h, title, lang, code } = shape.props;
    return (
      <HTMLContainer style={{ width: w, height: h, pointerEvents: 'all' }}>
        <div className="shape-code" data-testid="code-block">
          <div className="shape-code__bar"><i /><i /><i /><span>{title}</span><em>{lang}</em></div>
          <pre>{tokenize(code, lang).map((t, i) => <span key={i} className={`tok-${t.t}`}>{t.v}</span>)}</pre>
        </div>
      </HTMLContainer>
    );
  }
  indicator(shape: CodeShape) { return <rect width={shape.props.w} height={shape.props.h} rx={10} />; }
}

/* ---------- mermaid diagram ---------- */
export type MermaidShape = TLBaseShape<'mermaid', { w: number; h: number; title: string; source: string }>;
let mermaidPromise: Promise<typeof import('mermaid').default> | null = null;
let mermaidTheme = '';
let mermaidSeq = 0;
const svgCache = new Map<string, string>();

async function renderMermaid(source: string, dark: boolean): Promise<{ svg?: string; error?: string }> {
  const key = `${dark ? 'd' : 'l'}|${source}`;
  const hit = svgCache.get(key);
  if (hit) return { svg: hit };
  try {
    mermaidPromise ??= import('mermaid').then((m) => m.default);
    const mermaid = await mermaidPromise;
    const theme = dark ? 'dark' : 'neutral';
    if (mermaidTheme !== theme) { mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme }); mermaidTheme = theme; }
    const { svg } = await mermaid.render(`mmd-${++mermaidSeq}`, source);
    if (svgCache.size > 60) svgCache.clear();
    svgCache.set(key, svg);
    return { svg };
  } catch (e) {
    document.getElementById(`dmmd-${mermaidSeq}`)?.remove(); // mermaid leaves an error node behind
    return { error: (e as Error).message.split('\n')[0] };
  }
}

function MermaidView({ source, dark }: { source: string; dark: boolean }) {
  // Start from the cache so a fresh render (for example during image export) is not left on "Rendering…".
  const [state, setState] = useState<{ svg?: string; error?: string; loading: boolean }>(() => {
    const hit = svgCache.get(`${dark ? 'd' : 'l'}|${source}`);
    return hit ? { svg: hit, loading: false } : { loading: true };
  });
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => { void renderMermaid(source, dark).then((r) => live && setState({ ...r, loading: false })); }, 150);
    return () => { live = false; clearTimeout(t); };
  }, [source, dark]);
  if (state.error) return <div className="shape-mermaid__error" data-testid="mermaid-error">Diagram error: {state.error}</div>;
  if (!state.svg) return <div className="shape-mermaid__loading">Rendering…</div>;
  return <div className="shape-mermaid__svg" data-testid="mermaid-svg" dangerouslySetInnerHTML={{ __html: state.svg }} />;
}

export class MermaidUtil extends BaseBoxShapeUtil<MermaidShape> {
  static override type = 'mermaid' as const;
  static override props: RecordProps<MermaidShape> = { w: T.number, h: T.number, title: T.string, source: T.string };
  getDefaultProps(): MermaidShape['props'] {
    return { w: 520, h: 360, title: 'Diagram', source: 'flowchart LR\n  A[Client] --> B{Gateway}\n  B --> C[(Redis)]\n  B --> D[(Postgres)]' };
  }
  override onResize(shape: MermaidShape, info: TLResizeInfo<MermaidShape>) { return resizeBox(shape, info); }
  component(shape: MermaidShape) {
    const dark = this.editor.user.getIsDarkMode();
    return (
      <HTMLContainer style={{ width: shape.props.w, height: shape.props.h, pointerEvents: 'all' }}>
        <div className="shape-mermaid" data-testid="mermaid">
          <div className="shape-mermaid__title">{shape.props.title}</div>
          <MermaidView source={shape.props.source} dark={dark} />
        </div>
      </HTMLContainer>
    );
  }
  indicator(shape: MermaidShape) { return <rect width={shape.props.w} height={shape.props.h} rx={10} />; }
}

/* ---------- API endpoint card ---------- */
export type ApiShape = TLBaseShape<'api-endpoint', { w: number; h: number; method: string; path: string; summary: string; auth: boolean; request: string; response: string }>;
export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

export class ApiEndpointUtil extends BaseBoxShapeUtil<ApiShape> {
  static override type = 'api-endpoint' as const;
  static override props: RecordProps<ApiShape> = { w: T.number, h: T.number, method: T.string, path: T.string, summary: T.string, auth: T.boolean, request: T.string, response: T.string };
  getDefaultProps(): ApiShape['props'] {
    return { w: 340, h: 170, method: 'GET', path: '/resource/:id', summary: 'What this endpoint does', auth: true, request: '', response: '200 { id, name }' };
  }
  override onResize(shape: ApiShape, info: TLResizeInfo<ApiShape>) { return resizeBox(shape, info); }
  component(shape: ApiShape) {
    const p = shape.props;
    return (
      <HTMLContainer style={{ width: p.w, height: p.h, pointerEvents: 'all' }}>
        <div className="shape-api" data-testid="api-endpoint">
          <div className="shape-api__head">
            <b className={`method method-${p.method.toLowerCase()}`}>{p.method}</b>
            <code>{p.path}</code>
            {p.auth && <span className="lock" title="Requires authentication">🔒</span>}
          </div>
          <p>{p.summary}</p>
          {p.request && <div className="io"><small>Request</small><code>{p.request}</code></div>}
          {p.response && <div className="io"><small>Response</small><code>{p.response}</code></div>}
        </div>
      </HTMLContainer>
    );
  }
  indicator(shape: ApiShape) { return <rect width={shape.props.w} height={shape.props.h} rx={10} />; }
}

/* ---------- database table card ---------- */
export type TableShape = TLBaseShape<'db-table', { w: number; h: number; name: string; columns: string }>;

/** "user_id uuid fk" -> { name, type, flags }. Flags are pk, fk, unique, null. */
export function parseColumn(line: string) {
  const [name = '', type = '', ...flags] = line.trim().split(/\s+/);
  return { name, type, flags: flags.map((f) => f.toLowerCase()) };
}

export class DbTableUtil extends BaseBoxShapeUtil<TableShape> {
  static override type = 'db-table' as const;
  static override props: RecordProps<TableShape> = { w: T.number, h: T.number, name: T.string, columns: T.string };
  getDefaultProps(): TableShape['props'] {
    return { w: 240, h: 190, name: 'table_name', columns: 'id uuid pk\nname text\ncreated_at timestamptz' };
  }
  override onResize(shape: TableShape, info: TLResizeInfo<TableShape>) { return resizeBox(shape, info); }
  component(shape: TableShape) {
    const rows = shape.props.columns.split('\n').filter((l) => l.trim()).map(parseColumn);
    return (
      <HTMLContainer style={{ width: shape.props.w, height: shape.props.h, pointerEvents: 'all' }}>
        <div className="shape-table" data-testid="db-table">
          <div className="shape-table__name">{shape.props.name}</div>
          <ul>
            {rows.map((r, i) => (
              <li key={i}>
                <span className="key">{r.flags.includes('pk') ? '🔑' : r.flags.includes('fk') ? '🔗' : ''}</span>
                <b>{r.name}</b><em>{r.type}</em>
              </li>
            ))}
          </ul>
        </div>
      </HTMLContainer>
    );
  }
  indicator(shape: TableShape) { return <rect width={shape.props.w} height={shape.props.h} rx={10} />; }
}

export const customShapeUtils = [CodeBlockUtil, MermaidUtil, ApiEndpointUtil, DbTableUtil];
export const CUSTOM_TYPES = ['code-block', 'mermaid', 'api-endpoint', 'db-table'] as const;
export { LANGUAGES };
