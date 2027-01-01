import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icons';

export interface Command { id: string; title: string; hint?: string; keywords?: string; icon: string; run: () => void }

/** Case-insensitive match on every word typed; returns commands ranked by where the match starts. */
export function filterCommands(commands: Command[], query: string): Command[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return commands;
  return commands
    .map((c) => {
      const hay = `${c.title} ${c.keywords ?? ''}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return null;
      return { c, score: c.title.toLowerCase().startsWith(words[0]) ? 0 : c.title.toLowerCase().includes(words[0]) ? 1 : 2 };
    })
    .filter((x): x is { c: Command; score: number } => !!x)
    .sort((a, b) => a.score - b.score)
    .map((x) => x.c);
}

export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const list = useMemo(() => filterCommands(commands, q), [commands, q]);
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => setI(0), [q]);
  useEffect(() => { active.current?.scrollIntoView({ block: 'nearest' }); }, [i]);
  const run = (c?: Command) => { if (!c) return; onClose(); setTimeout(c.run, 0); };
  return (
    <div className="modal-backdrop top" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-label="Command palette">
        <div className="palette-input"><Icon name="search" size={18} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a command…" aria-label="Command"
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(x + 1, list.length - 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(x - 1, 0)); }
              else if (e.key === 'Enter') run(list[i]);
            }} />
        </div>
        <div className="palette-list" role="listbox">
          {list.length === 0 && <p className="muted center pad">No matching command</p>}
          {list.map((c, idx) => (
            <button key={c.id} ref={idx === i ? active : undefined} role="option" aria-selected={idx === i} className={idx === i ? 'on' : ''} onMouseMove={() => setI(idx)} onClick={() => run(c)}>
              <Icon name={c.icon} size={16} /><span>{c.title}</span>{c.hint && <kbd>{c.hint}</kbd>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
