/** A tiny regex tokenizer for the code-block shape. Not a parser: good enough to make snippets readable. */
export type TokenType = 'kw' | 'str' | 'num' | 'com' | 'fn' | 'key' | 'lit' | 'pun' | 'txt';
export interface Token { t: TokenType; v: string }

interface Spec { kw: string[]; line: string[]; block?: [string, string]; quotes: string; ci?: boolean; vars?: boolean; jsonKeys?: boolean }

const JS = 'const let var function return if else for while do switch case break continue new class extends import export from default async await try catch finally throw typeof instanceof in of void delete yield interface type enum implements public private protected readonly static as this super null undefined true false'.split(' ');
const SPECS: Record<string, Spec> = {
  js: { kw: JS, line: ['//'], block: ['/*', '*/'], quotes: '"\'`' },
  python: { kw: 'def class return if elif else for while in not and or is import from as with try except finally raise lambda yield pass break continue None True False async await self global nonlocal'.split(' '), line: ['#'], quotes: '"\'' },
  json: { kw: ['true', 'false', 'null'], line: [], quotes: '"', jsonKeys: true },
  sql: { kw: 'select from where and or not insert into values update set delete create table alter drop index primary key foreign references join left right inner outer on group by order having limit offset as distinct union all null is in like between exists case when then else end default unique constraint returning with'.split(' '), line: ['--'], block: ['/*', '*/'], quotes: '\'"', ci: true },
  bash: { kw: 'if then else elif fi for while do done case esac function in echo export cd ls cat grep sudo npm docker git curl kubectl'.split(' '), line: ['#'], quotes: '"\'', vars: true },
  go: { kw: 'func package import var const type struct interface map chan go defer return if else for range switch case default break continue select nil true false'.split(' '), line: ['//'], block: ['/*', '*/'], quotes: '"\'`' },
  rust: { kw: 'fn let mut pub struct enum impl trait use mod match if else for while loop return self Self crate as where async await move ref const static true false None Some Ok Err'.split(' '), line: ['//'], block: ['/*', '*/'], quotes: '"\'' },
  yaml: { kw: ['true', 'false', 'null'], line: ['#'], quotes: '"\'' },
};
const ALIASES: Record<string, string> = { javascript: 'js', typescript: 'js', ts: 'js', tsx: 'js', jsx: 'js', py: 'python', sh: 'bash', shell: 'bash', zsh: 'bash', golang: 'go', rs: 'rust', yml: 'yaml', postgres: 'sql' };
export const LANGUAGES = ['typescript', 'javascript', 'python', 'go', 'rust', 'sql', 'json', 'yaml', 'bash', 'text'] as const;

export function tokenize(code: string, lang: string): Token[] {
  const key = lang.toLowerCase();
  const spec = SPECS[ALIASES[key] ?? key];
  if (!spec) return code ? [{ t: 'txt', v: code }] : [];
  const kws = new Set(spec.ci ? spec.kw.map((k) => k.toLowerCase()) : spec.kw);
  const out: Token[] = [];
  const push = (t: TokenType, v: string) => {
    const last = out[out.length - 1];
    if (last && last.t === t && (t === 'txt' || t === 'pun')) last.v += v; else out.push({ t, v });
  };
  const num = /(?:0x[\da-f]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)/iy;
  const ident = /[A-Za-z_$][\w$]*/y;
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    const line = spec.line.find((m) => code.startsWith(m, i));
    if (line) {
      const end = code.indexOf('\n', i);
      const e = end < 0 ? code.length : end;
      push('com', code.slice(i, e)); i = e; continue;
    }
    if (spec.block && code.startsWith(spec.block[0], i)) {
      const end = code.indexOf(spec.block[1], i + spec.block[0].length);
      const e = end < 0 ? code.length : end + spec.block[1].length;
      push('com', code.slice(i, e)); i = e; continue;
    }
    if (spec.quotes.includes(c)) {
      let j = i + 1;
      while (j < code.length && code[j] !== c && (c === '`' || code[j] !== '\n')) j += code[j] === '\\' ? 2 : 1;
      const e = Math.min(j + 1, code.length);
      const text = code.slice(i, e);
      const isKey = spec.jsonKeys && /^\s*:/.test(code.slice(e, e + 20));
      push(isKey ? 'key' : 'str', text); i = e; continue;
    }
    if (spec.vars && c === '$') {
      const m = /\$(?:\{[^}]*\}|[A-Za-z_]\w*)/y; m.lastIndex = i;
      const r = m.exec(code);
      if (r) { push('lit', r[0]); i += r[0].length; continue; }
    }
    if (/\d/.test(c)) {
      num.lastIndex = i;
      const r = num.exec(code);
      if (r) { push('num', r[0]); i += r[0].length; continue; }
    }
    if (/[A-Za-z_$]/.test(c)) {
      ident.lastIndex = i;
      const w = ident.exec(code)![0];
      const next = code.slice(i + w.length).match(/^\s*\(/);
      push(kws.has(spec.ci ? w.toLowerCase() : w) ? 'kw' : next ? 'fn' : 'txt', w);
      i += w.length; continue;
    }
    push(/[{}()[\];,.:<>=+\-*/%!&|^~?@]/.test(c) ? 'pun' : 'txt', c);
    i++;
  }
  return out;
}
