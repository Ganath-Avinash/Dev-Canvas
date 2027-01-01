import { useEffect, useState } from 'react';

interface Toast { id: number; text: string; kind: 'info' | 'error' | 'success' }
const bus = new EventTarget();
let seq = 0;

export const toast = (text: string, kind: Toast['kind'] = 'info') =>
  bus.dispatchEvent(new CustomEvent('toast', { detail: { id: ++seq, text, kind } satisfies Toast }));

export function Toasts() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    const on = (e: Event) => {
      const t = (e as CustomEvent<Toast>).detail;
      setItems((xs) => [...xs.slice(-3), t]);
      setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== t.id)), 3500);
    };
    bus.addEventListener('toast', on);
    return () => bus.removeEventListener('toast', on);
  }, []);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((t) => <div key={t.id} className={`toast toast-${t.kind}`}>{t.text}</div>)}
    </div>
  );
}
