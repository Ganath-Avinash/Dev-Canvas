import { describe, it, expect } from 'vitest';
import { TEMPLATES, templateById } from './templates';
import { timeAgo, initials } from './util';

describe('templates', () => {
  it('has unique ids and every template builds shapes of known types with unique shape ids', () => {
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
    const known = new Set(['geo', 'note', 'text', 'arrow', 'mermaid', 'db-table', 'api-endpoint', 'code-block']);
    for (const t of TEMPLATES) {
      const shapes = t.build(100, 200);
      expect(new Set(shapes.map((s) => s.id)).size).toBe(shapes.length);
      for (const s of shapes) {
        expect(known.has(s.type)).toBe(true);
        expect(s.id.startsWith('shape:')).toBe(true);
        expect(Number.isFinite(s.x) && Number.isFinite(s.y)).toBe(true);
      }
    }
    expect(templateById('blank')!.build(0, 0)).toEqual([]);
  });

  it('places shapes relative to the origin and generates fresh ids on every call', () => {
    const a = templateById('kanban')!.build(0, 0);
    const b = templateById('kanban')!.build(500, 300);
    expect(b[0].x - a[0].x).toBe(500);
    expect(b[0].y - a[0].y).toBe(300);
    expect(b[0].id).not.toBe(a[0].id);
  });

  it('gives arrows a start and end relative to their own position', () => {
    const arrows = templateById('architecture')!.build(0, 0).filter((s) => s.type === 'arrow');
    expect(arrows.length).toBeGreaterThan(2);
    expect(arrows[0].props.start).toEqual({ x: 0, y: 0 });
  });
});

describe('util', () => {
  it('formats relative times', () => {
    const now = Date.parse('2027-01-01T12:00:00Z');
    expect(timeAgo('2027-01-01T11:59:50Z', now)).toBe('just now');
    expect(timeAgo('2027-01-01T11:30:00Z', now)).toBe('30 min ago');
    expect(timeAgo('2027-01-01T09:00:00Z', now)).toBe('3 h ago');
    expect(timeAgo('2026-12-30T12:00:00Z', now)).toBe('2 d ago');
    expect(timeAgo(undefined, now)).toBe('');
  });
  it('makes initials', () => {
    expect(initials('Ana Lopez')).toBe('AL');
    expect(initials('bob_smith')).toBe('BS');
    expect(initials('')).toBe('?');
  });
});
