import { describe, it, expect } from 'vitest';
import { tokenize } from './highlight';

const join = (code: string, lang: string) => tokenize(code, lang).map((t) => t.v).join('');
const types = (code: string, lang: string) => tokenize(code, lang).filter((t) => t.t !== 'txt' && t.t !== 'pun').map((t) => `${t.t}:${t.v}`);

describe('tokenize', () => {
  it('never loses or reorders characters', () => {
    const samples: [string, string][] = [
      ['const x = `a ${b}` + "s\\"q"; // hi\nfoo(1.5e3, 0xff) /* c */', 'typescript'],
      ['def f(a):\n  return "x" # c', 'python'],
      ['{"a": [1, true, null], "b": "c"}', 'json'],
      ['SELECT id FROM t WHERE x = \'y\' -- c', 'sql'],
      ['echo "$HOME" ${X} # c', 'bash'],
      ['unterminated "string', 'go'],
      ['/* unterminated', 'rust'],
      ['anything at all\n', 'no-such-lang'],
    ];
    for (const [code, lang] of samples) expect(join(code, lang)).toBe(code);
  });

  it('classifies keywords, strings, numbers, comments and calls', () => {
    expect(types('const n = 42; // done\nrun("x")', 'ts')).toEqual(['kw:const', 'num:42', 'com:// done', 'fn:run', 'str:"x"']);
  });

  it('treats json keys differently from values and matches sql keywords case-insensitively', () => {
    expect(types('{"a": "b"}', 'json')).toEqual(['key:"a"', 'str:"b"']);
    expect(types('select * From t', 'sql')).toEqual(['kw:select', 'kw:From']);
  });

  it('highlights bash variables and leaves unknown languages as plain text', () => {
    expect(types('echo $HOME', 'sh')).toEqual(['kw:echo', 'lit:$HOME']);
    expect(tokenize('hello', 'text')).toEqual([{ t: 'txt', v: 'hello' }]);
    expect(tokenize('', 'ts')).toEqual([]);
  });
});
