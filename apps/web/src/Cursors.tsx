import { useEffect, useState } from 'react';
import { useEditor, useValue } from 'tldraw';
import type { CollabHandle } from './useYjsStore';

interface Remote { clientId: number; id: string; color: string; x: number; y: number }

/** Renders other users' pointers from Yjs awareness, and publishes ours. */
export function Cursors({ collab }: { collab: CollabHandle }) {
  const editor = useEditor();
  const [remotes, setRemotes] = useState<Remote[]>([]);
  // Re-render when the camera moves so screen positions stay correct.
  useValue('camera', () => editor.getCamera(), [editor]);

  useEffect(() => {
    const aw = collab.provider.awareness;
    const onChange = () => {
      const out: Remote[] = [];
      aw.getStates().forEach((s, clientId) => {
        if (clientId === aw.clientID || !s.user || !s.cursor) return;
        out.push({ clientId, id: s.user.id, color: s.user.color, x: s.cursor.x, y: s.cursor.y });
      });
      setRemotes(out);
    };
    aw.on('change', onChange);
    const onMove = () => {
      const p = editor.inputs.currentPagePoint;
      aw.setLocalStateField('cursor', { x: p.x, y: p.y });
    };
    const el = editor.getContainer();
    el.addEventListener('pointermove', onMove);
    const onLeave = () => aw.setLocalStateField('cursor', null);
    el.addEventListener('pointerleave', onLeave);
    return () => { aw.off('change', onChange); el.removeEventListener('pointermove', onMove); el.removeEventListener('pointerleave', onLeave); };
  }, [editor, collab]);

  return (
    <>
      {remotes.map((r) => {
        const v = editor.pageToViewport({ x: r.x, y: r.y });
        return (
          <div key={r.clientId} style={{ position: 'absolute', left: v.x, top: v.y, pointerEvents: 'none', zIndex: 999 }}>
            <svg width="16" height="16" viewBox="0 0 16 16"><path d="M1 1l5 13 2-5 5-2z" fill={r.color} /></svg>
            <span style={{ background: r.color, color: '#fff', fontSize: 11, padding: '1px 5px', borderRadius: 4, marginLeft: 10 }}>{r.id}</span>
          </div>
        );
      })}
    </>
  );
}
