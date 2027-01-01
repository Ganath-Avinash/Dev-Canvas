/** Starter layouts. Each returns plain shape partials that `editor.createShapes` accepts. */
export interface ShapePartial { id: string; type: string; x: number; y: number; props: Record<string, unknown> }
export interface Template { id: string; name: string; description: string; emoji: string; build: (ox: number, oy: number) => ShapePartial[] }

let n = 0;
const sid = () => `shape:tpl_${Date.now().toString(36)}_${(n++).toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
const rich = (text: string) => ({
  type: 'doc',
  content: text.split('\n').map((line) => (line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' })),
});

const box = (x: number, y: number, w: number, h: number, label: string, color = 'blue', fill = 'semi'): ShapePartial =>
  ({ id: sid(), type: 'geo', x, y, props: { geo: 'rectangle', w, h, color, fill, richText: rich(label) } });
const note = (x: number, y: number, text: string, color = 'yellow'): ShapePartial =>
  ({ id: sid(), type: 'note', x, y, props: { color, richText: rich(text) } });
const label = (x: number, y: number, text: string, size = 'm'): ShapePartial =>
  ({ id: sid(), type: 'text', x, y, props: { size, richText: rich(text), autoSize: true } });
const arrow = (x1: number, y1: number, x2: number, y2: number, color = 'grey'): ShapePartial =>
  ({ id: sid(), type: 'arrow', x: x1, y: y1, props: { start: { x: 0, y: 0 }, end: { x: x2 - x1, y: y2 - y1 }, color, arrowheadEnd: 'arrow' } });
const shift = (shapes: ShapePartial[], ox: number, oy: number) => shapes.map((s) => ({ ...s, x: s.x + ox, y: s.y + oy }));

export const TEMPLATES: Template[] = [
  {
    id: 'blank', name: 'Blank board', emoji: '▫️', description: 'Start from an empty canvas.', build: () => [],
  },
  {
    id: 'architecture', name: 'System architecture', emoji: '🏗️', description: 'Client, gateway, cache and database with data flow.',
    build: (ox, oy) => shift([
      label(0, -70, 'System architecture', 'l'),
      box(0, 100, 180, 90, 'Web client', 'violet'),
      box(300, 100, 180, 90, 'API gateway', 'blue'),
      box(600, 0, 180, 90, 'Redis\n(cache, pub/sub)', 'red'),
      box(600, 200, 180, 90, 'PostgreSQL', 'green'),
      box(300, 300, 180, 90, 'Worker', 'orange'),
      arrow(180, 145, 300, 145), arrow(480, 125, 600, 60), arrow(480, 165, 600, 245), arrow(390, 190, 390, 300),
      note(0, 260, 'Add latency budgets and owners to each box'),
    ], ox, oy),
  },
  {
    id: 'sequence', name: 'Sequence diagram', emoji: '🔁', description: 'A Mermaid sequence diagram you can edit as text.',
    build: (ox, oy) => [{
      id: sid(), type: 'mermaid', x: ox, y: oy, props: {
        w: 620, h: 420, title: 'Login flow',
        source: 'sequenceDiagram\n  participant U as User\n  participant W as Web\n  participant G as Gateway\n  participant D as Database\n  U->>W: Enter credentials\n  W->>G: POST /auth/login\n  G->>D: Look up user\n  D-->>G: User row\n  G-->>W: Token\n  W-->>U: Signed in',
      },
    }],
  },
  {
    id: 'erd', name: 'Database schema (ERD)', emoji: '🗄️', description: 'Three linked tables with keys.',
    build: (ox, oy) => shift([
      { id: sid(), type: 'db-table', x: 0, y: 0, props: { w: 240, h: 190, name: 'tenants', columns: 'id uuid pk\nname text\ncreated_at timestamptz' } },
      { id: sid(), type: 'db-table', x: 380, y: 0, props: { w: 240, h: 190, name: 'boards', columns: 'id text pk\ntenant_id uuid fk\nname text\nstate bytea\nstarred bool' } },
      { id: sid(), type: 'db-table', x: 760, y: 0, props: { w: 240, h: 190, name: 'board_versions', columns: 'id text pk\nboard_id text fk\nlabel text\ndata text' } },
      arrow(240, 60, 380, 60), arrow(620, 60, 760, 60),
    ], ox, oy),
  },
  {
    id: 'api', name: 'API design', emoji: '🔌', description: 'Endpoint cards for a small REST resource.',
    build: (ox, oy) => shift([
      label(0, -60, 'Boards API', 'l'),
      { id: sid(), type: 'api-endpoint', x: 0, y: 0, props: { w: 340, h: 170, method: 'GET', path: '/boards', summary: 'List boards in the workspace', auth: true, request: '', response: '200 [{ id, name, starred }]' } },
      { id: sid(), type: 'api-endpoint', x: 380, y: 0, props: { w: 340, h: 170, method: 'POST', path: '/boards', summary: 'Create a board', auth: true, request: '{ "name": "Sprint 12" }', response: '200 { id, name }' } },
      { id: sid(), type: 'api-endpoint', x: 760, y: 0, props: { w: 340, h: 170, method: 'DELETE', path: '/boards/:id', summary: 'Delete a board and its history', auth: true, request: '', response: '200 { ok: true }' } },
    ], ox, oy),
  },
  {
    id: 'kanban', name: 'Kanban', emoji: '📋', description: 'To do, doing and done columns with starter tickets.',
    build: (ox, oy) => {
      const cols = ['To do', 'Doing', 'Done'];
      const colors = ['grey', 'blue', 'green'];
      const shapes: ShapePartial[] = [];
      cols.forEach((c, i) => {
        shapes.push(box(i * 300, 0, 270, 520, c, colors[i], 'none'));
        shapes.push(label(i * 300 + 14, 10, c, 'm'));
      });
      shapes.push(note(15, 70, 'Write the design doc'), note(15, 290, 'Set up CI', 'light-blue'));
      shapes.push(note(315, 70, 'Build the gateway', 'orange'));
      shapes.push(note(615, 70, 'Pick a name', 'light-green'));
      return shift(shapes, ox, oy);
    },
  },
  {
    id: 'retro', name: 'Retrospective', emoji: '🔍', description: 'Went well, to improve and action items.',
    build: (ox, oy) => {
      const cols: [string, string][] = [['Went well', 'light-green'], ['To improve', 'orange'], ['Actions', 'light-blue']];
      const shapes: ShapePartial[] = [label(0, -70, 'Sprint retrospective', 'l')];
      cols.forEach(([c, color], i) => {
        shapes.push(box(i * 300, 0, 270, 460, c, color, 'none'), label(i * 300 + 14, 10, c), note(i * 300 + 15, 70, 'Add a sticky note', color));
      });
      return shift(shapes, ox, oy);
    },
  },
];

export const templateById = (id: string) => TEMPLATES.find((t) => t.id === id);
