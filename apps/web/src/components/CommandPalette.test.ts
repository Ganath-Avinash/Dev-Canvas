import { describe, it, expect } from 'vitest';
import { filterCommands, type Command } from './CommandPalette';

const mk = (title: string, keywords = ''): Command => ({ id: title, title, keywords, icon: 'x', run: () => {} });
const cmds = [mk('Insert code block', 'snippet'), mk('Toggle dark mode', 'theme'), mk('Export as PNG', 'image download'), mk('Open chat')];

describe('filterCommands', () => {
  it('returns everything for an empty query', () => expect(filterCommands(cmds, '  ')).toHaveLength(4));
  it('matches every typed word against title and keywords, in any order', () => {
    expect(filterCommands(cmds, 'dark toggle').map((c) => c.title)).toEqual(['Toggle dark mode']);
    expect(filterCommands(cmds, 'image').map((c) => c.title)).toEqual(['Export as PNG']);
    expect(filterCommands(cmds, 'zzz')).toEqual([]);
  });
  it('ranks title-prefix matches first', () => {
    expect(filterCommands(cmds, 'o').map((c) => c.title)[0]).toBe('Open chat');
  });
});
