// Generates the synthetic edge cases for the golden test (deterministic: fixed seeds, no private data).
//
// Usage: node test/engine/make-synth-cases.ts <out-dir>
//   then:  <ref>/run-ref.sh <out-dir>     (writes expected.json into every case with the real IntelliJ engine)
//   then:  node test/engine/golden.test.ts <out-dir>
//
// Every case is a folder <out-dir>/<name>/ with a.txt and b.txt.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2];
if (!out) {
  console.error('Usage: node test/engine/make-synth-cases.ts <out-dir>');
  process.exit(2);
}

let counter = 0;

function add(name: string, a: string | Uint8Array, b: string | Uint8Array): void {
  const dir = join(out, 's' + String(++counter).padStart(3, '0') + '-' + name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a.txt'), a);
  writeFileSync(join(dir, 'b.txt'), b);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function int(rnd: () => number, n: number): number {
  return Math.floor(rnd() * n);
}

function pick<T>(rnd: () => number, items: readonly T[]): T {
  return items[int(rnd, items.length)];
}

function lines(...items: string[]): string {
  return items.join('\n') + '\n';
}

//
// Basics: empty texts and trailing newlines
//

add('both-empty', '', '');
add('empty-vs-text', '', 'hello\nworld\n');
add('text-vs-empty', 'hello\nworld\n', '');
add('empty-vs-newline', '', '\n');
add('newline-vs-empty', '\n', '');
add('empty-vs-one-line-no-eol', '', 'x');
add('identical', 'a\nb\nc\n', 'a\nb\nc\n');
add('no-eol-left', 'a\nb\nc', 'a\nb\nc\n');
add('no-eol-right', 'a\nb\nc\n', 'a\nb\nc');
add('no-eol-both-last-changed', 'alpha\nbeta\ngamma', 'alpha\nbeta\ndelta');
add('eol-and-last-changed', 'alpha\nbeta\ngamma\n', 'alpha\nbeta\ndelta');
add('no-eol-and-last-changed', 'alpha\nbeta\ngamma', 'alpha\nbeta\ndelta\n');
add('only-newlines', '\n\n\n', '\n');
add('only-newlines-grow', '\n', '\n\n\n\n');
add('single-line-insert-word', 'hello world', 'hello brave new world');
add('single-line-all-different', 'hello world', 'goodbye moon');
add('trailing-blank-lines-added', 'first line\nsecond line\n', 'first line\nsecond line\n\n\n');
add('trailing-blank-lines-removed', 'first line\nsecond line\n\n\n\n', 'first line\nsecond line');
add('leading-blank-lines-added', 'first line\nsecond line\n', '\n\n\nfirst line\nsecond line\n');
add('last-line-changed-plus-eol', 'x\na', 'x\nb\n');
add('last-line-changed-plus-two-eol', 'x\nfoo bar', 'x\nfoo baz\n\n');
add('eol-vs-two-eol', 'a\n', 'a\n\n');
add('text-vs-text-plus-blank-no-eol', 'some text here', 'some text here\n\n');
add('change-then-blank-tail', 'keep one\nold value here\n', 'keep one\nnew value here\n\n\n');

//
// Whitespace
//

add('ws-indent-added', lines('function f() {', 'return 1;', 'return 2;', '}'), lines('function f() {', '    return 1;', '    return 2;', '}'));
add('ws-trailing-added', lines('first line', 'second line', 'third line'), lines('first line  ', 'second line\t', 'third line'));
add('ws-tabs-vs-spaces', lines('if (x) {', '\tcall(a, b);', '\t\tnested(c);', '}'), lines('if (x) {', '    call(a, b);', '        nested(c);', '}'));
add('ws-inner-spaces', lines('a b  c', 'ab c', 'x = y + z;', 'no change'), lines('a  b c', 'a bc', 'x=y+z;', 'no change'));
add('ws-only-lines-vs-empty', lines('alpha line', '   ', 'beta line', '\t', 'gamma line'), lines('alpha line', '', 'beta line', '', 'gamma line'));
add('ws-empty-vs-ws-only-file', '', '   \n\t\n  ');
add('ws-mixed-real-change', lines('  keep me', 'value = 1', '  tail'), lines('keep me', '  value = 2', 'tail  '));
add('ws-line-joined', lines('call(a,', '     b,', '     c);'), lines('call(a, b, c);'));
add('ws-line-split', lines('val x = listOf(1, 2, 3)'), lines('val x = listOf(', '  1,', '  2,', '  3', ')'));
add('ws-trailing-tab-only', lines('one', 'two', 'three'), lines('one\t', 'two', 'three\t\t'));
add('ws-chunks-edges',
    lines('header line', '  indented alpha', 'real change old', '  indented omega', 'footer line'),
    lines('header line', 'indented alpha', 'real change new value', '    indented omega', 'footer line'));
add('ws-chunks-insert-blank-around',
    lines('begin block', 'middle statement one', 'end block'),
    lines('begin block', '', '  middle statement one', '', 'end block'));
add('ws-chunks-only-ws-block',
    lines('aaa bbb', 'ccc ddd', 'eee fff', 'ggg hhh'),
    lines('aaa  bbb', '  ccc ddd', 'eee fff  ', 'ggg hhh'));

//
// Reindented and moved blocks, blank lines
//

const fn = (name: string, body: string[]): string[] => [`fun ${name}() {`, ...body.map(l => '  ' + l), '}', ''];
add('reindented-block',
    lines('fun main() {', '  val a = compute(1)', '  val b = compute(2)', '  println(a + b)', '}'),
    lines('fun main() {', '  if (enabled) {', '    val a = compute(1)', '    val b = compute(2)', '    println(a + b)', '  }', '}'));
add('reindented-block-with-change',
    lines('fun main() {', '  val a = compute(1)', '  val b = compute(2)', '  println(a + b)', '}'),
    lines('fun main() {', '  try {', '    val a = compute(1)', '    val b = compute(3, true)', '    println(a + b)', '  } finally {', '    close()', '  }', '}'));
add('moved-block',
    lines(...fn('first', ['doFirst()', 'return 1']), ...fn('second', ['doSecond()', 'return 2']), ...fn('third', ['doThird()', 'return 3'])),
    lines(...fn('third', ['doThird()', 'return 3']), ...fn('first', ['doFirst()', 'return 1']), ...fn('second', ['doSecond()', 'return 2'])));
add('moved-lines-within-block',
    lines('import a.b.c', 'import d.e.f', 'import g.h.i', 'import j.k.l', '', 'class X'),
    lines('import j.k.l', 'import a.b.c', 'import g.h.i', 'import d.e.f', '', 'class X'));
add('duplicate-function-inserted',
    lines(...fn('alpha', ['step(1)', 'step(2)']), ...fn('gamma', ['step(5)', 'step(6)'])),
    lines(...fn('alpha', ['step(1)', 'step(2)']), ...fn('beta', ['step(1)', 'step(2)']), ...fn('gamma', ['step(5)', 'step(6)'])));
add('similar-function-inserted-before',
    lines(...fn('handler', ['validate(input)', 'process(input)', 'return ok'])),
    lines(...fn('handlerV2', ['validate(input)', 'process(input, strict)', 'return ok']), ...fn('handler', ['validate(input)', 'process(input)', 'return ok'])));
add('blank-line-inserted', lines('one two three', 'four five six', 'seven eight nine'), lines('one two three', '', 'four five six', '', '', 'seven eight nine'));
add('blank-line-deleted', lines('one two three', '', '', 'four five six', '', 'seven eight nine'), lines('one two three', 'four five six', 'seven eight nine'));
add('blank-lines-shuffled', lines('aaaa', '', 'bbbb', 'cccc', '', '', 'dddd'), lines('aaaa', 'bbbb', '', '', 'cccc', 'dddd', ''));
add('swap-two-lines', lines('line number one', 'line number two', 'line number three'), lines('line number two', 'line number one', 'line number three'));
add('reverse-lines', lines('first aaa', 'second bbb', 'third ccc', 'fourth ddd', 'fifth eee'), lines('fifth eee', 'fourth ddd', 'third ccc', 'second bbb', 'first aaa'));
add('change-at-start', lines('OLD first line', 'same 1', 'same 2', 'same 3'), lines('NEW first line here', 'same 1', 'same 2', 'same 3'));
add('change-at-end', lines('same 1', 'same 2', 'same 3', 'OLD last line'), lines('same 1', 'same 2', 'same 3', 'NEW last line here'));
add('all-lines-changed', lines('aaa bbb ccc', 'ddd eee fff', 'ggg hhh iii'), lines('aaa xxx ccc', 'ddd eee yyy', 'zzz hhh iii'));
add('nothing-in-common', lines('alpha beta', 'gamma delta'), lines('1234 5678', '90 ab cd ef', 'ghij'));

//
// Second step of the by-line comparison (lines equal ignoring whitespace) and unimportant lines
//

add('iw-align-fewer-right', lines(' {', '  {', '   {'), lines('  {', '   {'));
add('iw-align-fewer-left', lines('   value()', ' value()'), lines(' value()', '  value()', '   value()', 'value()'));
add('iw-align-reversed', lines(' item {', '  item {', '   item {'), lines('   item {', '  item {', ' item {'));
add('iw-align-many',
    lines(...Array.from({ length: 14 }, (_, i) => ' '.repeat(i % 5) + 'repeat this line')),
    lines(...Array.from({ length: 11 }, (_, i) => ' '.repeat((i * 3) % 5) + 'repeat this line')));
add('iw-align-mixed',
    lines('begin', '  call one', '    call one', 'call one', 'middle part', '\tcall two', 'call two', 'end'),
    lines('begin', 'call one', '  call one', 'middle part', 'call two', '    call two', '\tcall two', 'end'));
add('unimportant-lines-only', lines('a', 'b', '}', '{', '', 'c', '}', '}'), lines('b', 'a', '{', '}', 'c', '', '}', '{', '}'));
add('unimportant-braces-shift',
    lines('if (a) {', '  x()', '}', 'if (b) {', '  y()', '}'),
    lines('if (a) {', '  x()', '}', 'if (c) {', '  z()', '}', 'if (b) {', '  y()', '}'));
add('repeated-lines-count-grow', lines(...Array.from({ length: 20 }, () => 'x = x + 1;')), lines(...Array.from({ length: 25 }, () => 'x = x + 1;')));
add('repeated-lines-count-shrink', lines('head', ...Array.from({ length: 30 }, () => '  }'), 'tail'), lines('head', ...Array.from({ length: 7 }, () => '  }'), 'tail'));
add('repeated-lines-with-insert',
    lines(...Array.from({ length: 12 }, (_, i) => (i % 3 === 0 ? 'section start' : i % 3 === 1 ? '  body body body' : 'section end'))),
    lines(...Array.from({ length: 15 }, (_, i) => (i % 3 === 0 ? 'section start' : i % 3 === 1 ? '  body body body' : 'section end'))));
add('repeated-pattern-modified',
    lines(...Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? 'item {' : '}'))),
    lines(...Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? (i % 10 === 0 ? 'item (changed) {' : 'item {') : '}'))));

//
// Words and punctuation
//

add('punctuation-only', lines('foo(a, b);', 'x = [1, 2, 3]', 'call{it}'), lines('foo[a; b]:', 'x = (1. 2. 3)', 'call<it>'));
add('punctuation-complex', '[ X { A ! B } Y ]', '( X ... Y )');
add('punctuation-added', lines('a b c d', 'value'), lines('a, b; c. d!', '"value"'));
add('version-numbers', '1.0.123 1.0.155', '1.0.123 1.0.134 1.0.155');
add('word-chunk-shift', lines('AX A Z', 'X A ZA', 'one two two three'), lines('AX AY AZ', 'XA YA ZA', 'one two three'));
add('underscore-and-dash', lines('foo_bar baz_qux', 'snake_case_name', 'kebab-case-name'), lines('foo-bar baz_quux', 'snake_case_other_name', 'kebab-case-other-name'));
add('operators-spacing', lines('a+b*c-d/e', 'x==y&&z!=w', 'i++;j--;'), lines('a + b * c - d / e', 'x == y && z != w', 'i++; j--;'));
add('java-to-kotlin',
    lines('String name = user.getName();', 'int count = list.size();', 'return name + count;'),
    lines('val name = user.name', 'val count = list.size', 'return name + count'));
add('natural-language-rewrap',
    lines('The quick brown fox jumps over the lazy dog and keeps', 'running through the forest until it reaches the river,', 'where it finally stops to drink.'),
    lines('The quick brown fox jumps over the lazy dog', 'and keeps running through the dark forest until it', 'reaches the river, where it finally stops', 'to drink some water.'));
add('json-like',
    lines('{', '  "name": "demo",', '  "version": "1.2.3",', '  "tags": ["a", "b"],', '  "nested": { "x": 1, "y": 2 }', '}'),
    lines('{', '  "name": "demo",', '  "version": "1.3.0",', '  "tags": ["a", "c", "b"],', '  "nested": { "x": 1, "z": 3, "y": 2 },', '  "extra": null', '}'));
add('yaml-reindent',
    lines('root:', '  child:', '    key: value', '    list:', '      - one', '      - two'),
    lines('root:', '  wrapper:', '    child:', '      key: value2', '      list:', '        - one', '        - three', '        - two'));
add('numbers-and-words', lines('timeout=30 retries=5 name=abc123', 'v2 v10 v100'), lines('timeout=300 retries=5 name=abc124', 'v2 v11 v100'));
add('first-word-in-line-matches',
    lines('alpha one two', 'beta three four', 'gamma five six'),
    lines('alpha one 2', 'inserted line here', 'beta 3 four', 'gamma five six seven'));

//
// Long lines
//

{
  const rnd = mulberry32(101);
  const vocab = Array.from({ length: 400 }, (_, i) => 'w' + i.toString(36) + 'x'.repeat(i % 4));
  const words: string[] = [];
  for (let i = 0; i < 6000; i++) words.push(pick(rnd, vocab));
  const changed = words.slice();
  for (let i = 40; i < changed.length; i += 97) changed[i] = 'CHANGED' + i;
  for (let i = 500; i < changed.length; i += 1500) changed.splice(i, 3);
  for (let i = 700; i < changed.length; i += 1300) changed.splice(i, 0, 'inserted', 'words', 'here');
  add('long-line-scattered-edits', words.join(' '), changed.join(' '));
  add('long-line-scattered-edits-eol', 'before\n' + words.join(' ') + '\nafter\n', 'before\n' + changed.join(', ') + '\nafter\n');
}
{
  const rnd = mulberry32(102);
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789+/';
  let a = '';
  for (let i = 0; i < 20000; i++) a += alphabet[int(rnd, alphabet.length)];
  let b = a;
  for (let i = 100; i < b.length; i += 811) b = b.slice(0, i) + 'ZZ' + b.slice(i + 1);
  add('long-line-no-spaces', a + '\n', b + '\n');
  let c = '';
  let d = '';
  for (let i = 0; i < 4000; i++) {
    c += alphabet[int(rnd, alphabet.length)];
    d += alphabet[int(rnd, alphabet.length)];
  }
  add('long-line-different', c, d);
}

//
// Unicode
//

add('cjk', lines('这是一个测试文本', '第二行没有变化', '中文字符比较'), lines('这是一个新的测试文本', '第二行没有变化', '中文字的比较结果'));
add('japanese-mixed', lines('これはテストです。', 'カタカナとひらがなと漢字', 'ｶﾀｶﾅ half width'), lines('これは新しいテストです。', 'カタカナやひらがなや漢字', 'ｶﾀｶﾅ ｶﾅ half-width'));
add('thai-javanese', lines('สวัสดีครับ ยินดีต้อนรับ', 'ꦲꦏ꧀ꦱꦫꦗꦮ text'), lines('สวัสดีค่ะ ยินดีต้อนรับครับ', 'ꦲꦏ꧀ꦱꦫ ꦗꦮ text2'));
add('hebrew', lines('שלום עולם, זהו טקסט לבדיקה', 'שׁוּרָה עִם נִקּוּד', 'mixed עברית and English'), lines('שלום לכולם, זהו טקסט חדש לבדיקה', 'שׁוּרָה עִם נִיקּוּד מָלֵא', 'mixed English and עברית'));
add('arabic-cyrillic-greek', lines('مرحبا بالعالم', 'Привет, мир! Это тест', 'Γειά σου Κόσμε'), lines('مرحبا يا عالم', 'Привет, большой мир! Это тесты', 'Γειά σας Κόσμε'));
add('emoji', lines('hello 😀 world 🎉', 'no emoji here', '👍👍👍'), lines('hello 😃 world 🎉🎉', 'no emoji here', '👍👎👍'));
add('emoji-zwj-flags', lines('family: 👨‍👩‍👧‍👦 flag: 🇮🇱 skin: 👍🏽', 'a𝒜b 𝔘𝔫𝔦'), lines('family: 👨‍👩‍👦 flag: 🇺🇸 skin: 👍🏿', 'a𝒝b 𝔘𝔫𝔦𝔠'));
add('surrogate-neighbours', '😀😀😀😀😀😀😀😀', '😀😀😁😀😀😀😃😀😀');
add('nbsp-vs-space', lines('a b c', 'x y', 'p q', 'keep this'), lines('a b c', 'x y', 'p q', 'keep this'));
add('nbsp-indent', lines('  indented with nbsp', '　ideographic space'), lines('  indented with nbsp', ' ideographic space'));
add('control-chars', lines('a\u001cb\u001dc\u001ed\u001fe', 'x\u000by\u000cz', 'n\u0085l p s', 'nul\u0000char'), lines('a b c\u001ed e', 'x y z', 'n l p s', 'nulchar'));
add('bom', '﻿abc\ndef\n', 'abc\ndef\n');
add('zero-width', lines('zero​width joi‍ner', 'soft­hyphen'), lines('zerowidth joiner', 'softhyphen'));
add('fullwidth', lines('ｆｕｌｌ １２３ ｗｉｄｔｈ', 'half 123 width'), lines('ｆｕｌｌ １２４ ｗｉｄｔｈｓ', 'half １２３ width'));
add('combining-marks', lines('café naïve', 'résumé'), lines('café naive', 'resumé'));
add('letter-categories', lines('ǅ ǈ ⅳ Ⅻ ª º ʰ ˀ ͺ', 'ß ı ſ Ω'), lines('ǅǈ ⅳⅫ ªº ʰˀ ͺ', 'ßıſ Ω changed'));
add('mixed-scripts-one-line', 'abc中文def日本語ghi😀jkl עברית 123', 'abc中丈def日本语ghi😁jkl עברי 124');
add('private-use-and-nonchars', lines('abc', 'x�y￾z'), lines('ab c', 'x y￿z'));
add('invalid-utf8', Uint8Array.from([0x61, 0xff, 0x62, 0x0a, 0xc3, 0x28, 0x0a, 0xe2, 0x82, 0x0a, 0x63, 0x0a]), Uint8Array.from([0x61, 0x62, 0x0a, 0xc3, 0xa9, 0x0a, 0xe2, 0x82, 0xac, 0x0a, 0x63, 0x0a]));

//
// Line separators (both sides normalize \r\n and \r to \n)
//

add('crlf-vs-lf', 'one\r\ntwo\r\nthree\r\n', 'one\ntwo\nthree\n');
add('crlf-with-change', 'one\r\ntwo\r\nthree\r\n', 'one\r\n2\r\nthree\r\nfour');
add('cr-only', 'one\rtwo\rthree', 'one\rtwo and a half\rthree\r');
add('mixed-eol', 'a line\r\nb line\rc line\nd line', 'a line\nb line changed\r\n\rc line\r\nd line\n');

//
// Every BMP code point as a potential word character (checks word splitting against the JVM's character tables)
//

for (let part = 0; part < 4; part++) {
  let a = '';
  let b = '';
  for (let c = part * 0x4000; c < (part + 1) * 0x4000; c++) {
    if (c === 0x0a || c === 0x0d) continue;
    if (c >= 0xd800 && c <= 0xdfff) continue;
    const ch = String.fromCharCode(c);
    a += `x${ch}y\nanchor line ${c}\n`;
    b += `x${ch}z\nanchor line ${c}\n`;
  }
  add('unicode-bmp-' + part, a, b);
}
{
  let a = '';
  let b = '';
  for (let c = 0x10000; c <= 0x10ffff; c += 251) {
    const ch = String.fromCodePoint(c);
    a += `x${ch}y\nanchor line ${c}\n`;
    b += `x${ch}z\nanchor line ${c}\n`;
  }
  add('unicode-supplementary', a, b);
}

//
// Big files
//

function codeLine(rnd: () => number, vocab: readonly string[]): string {
  const indent = pick(rnd, ['', '  ', '    ', '      ', '\t', '\t\t']);
  const id = (): string => pick(rnd, vocab);
  switch (int(rnd, 14)) {
    case 0: return '';
    case 1: return indent + '}';
    case 2: return indent + '{';
    case 3: return indent + `return ${id()};`;
    case 4: return indent + `${id()}(${id()}, ${id()});`;
    case 5: return indent + `if (${id()} == ${id()}) {`;
    case 6: return indent + `// ${id()} ${id()} ${id()}`;
    case 7: return indent + `val ${id()} = "${id()} ${id()}";`;
    case 8: return indent + `${id()}.${id()}().${id()}(${int(rnd, 100)});`;
    case 9: return indent + `for (${id()} in ${id()}) {`;
    case 10: return indent + `} else {`;
    case 11: return indent + `${id()} += ${int(rnd, 10)};`;
    case 12: return indent + `x`;
    default: return indent + `fun ${id()}(${id()}: ${id()}): ${id()} {`;
  }
}

const IDS = ['alpha', 'beta', 'gamma', 'delta', 'value', 'result', 'index', 'count', 'name', 'item', 'list', 'map', 'key', 'node', 'tmp', 'foo', 'bar',
  'baz', 'user', 'data'];

{
  const rnd = mulberry32(201);
  const a: string[] = [];
  for (let i = 0; i < 6000; i++) a.push(codeLine(rnd, IDS));
  const b = a.slice();
  for (let i = 30; i < b.length; i += 97) b[i] = b[i] + ' // edited ' + i;
  for (let i = 60; i < b.length; i += 389) b.splice(i, 4);
  for (let i = 90; i < b.length; i += 431) b.splice(i, 0, 'inserted line one ' + i, '', '  inserted line two');
  for (let i = 120; i < b.length; i += 503) b[i] = '    ' + b[i];
  for (let i = 150; i < b.length; i += 601) b[i] = b[i].replace(/\(/g, '[').replace(/\)/g, ']');
  add('big-6000-lines-scattered-edits', lines(...a), lines(...b));
}
{
  const a = Array.from({ length: 3000 }, (_, i) => `left unique line number ${i} with some text`);
  const b = Array.from({ length: 3200 }, (_, i) => `right side content ${i * 7} is different`);
  add('big-completely-different-unique', lines(...a), lines(...b));
}
{
  const rnd = mulberry32(202);
  const vocab = Array.from({ length: 150 }, (_, i) => `shared statement number ${i} (${'x'.repeat(i % 7)})`);
  const a = Array.from({ length: 2500 }, () => pick(rnd, vocab));
  const b = Array.from({ length: 2400 }, () => pick(rnd, vocab));
  add('big-different-shared-vocabulary', lines(...a), lines(...b));
}
{
  const rnd = mulberry32(203);
  const a: string[] = [];
  for (let i = 0; i < 9000; i++) a.push(codeLine(rnd, IDS));
  const b: string[] = [];
  for (let i = 0; i < a.length; i++) {
    const r = rnd();
    if (r < 0.03) continue;
    if (r < 0.06) b.push(codeLine(rnd, IDS));
    if (r < 0.09) b.push(a[i].trimStart());
    else if (r < 0.12) b.push(a[i].replace(/[a-z]+/, 'renamed'));
    else b.push(a[i]);
  }
  add('big-9000-lines-random-edits', lines(...a), lines(...b));
}

//
// IntelliJ's "too big" paths
//

{
  // By-line: Myers gives up (difference above the threshold), the patience fallback finds no unique lines
  // and gives up too -> DiffTooBigException out of compareLines.
  const rnd = mulberry32(301);
  const vocab = Array.from({ length: 2000 }, (_, i) => `common line ${i.toString(36)} payload`);
  const a = Array.from({ length: 16000 }, () => pick(rnd, vocab));
  const b = Array.from({ length: 16000 }, () => pick(rnd, vocab));
  add('toobig-by-line', lines(...a), lines(...b));
}
{
  // By-line: Myers gives up, the patience fallback succeeds thanks to unique anchor lines.
  const rnd = mulberry32(302);
  const vocab = Array.from({ length: 500 }, (_, i) => `noise line ${i.toString(36)} content`);
  const a: string[] = [];
  const b: string[] = [];
  for (let i = 0; i < 8000; i++) {
    a.push(`unique anchor line ${i}`, pick(rnd, vocab), pick(rnd, vocab));
    b.push(`unique anchor line ${i}`, pick(rnd, vocab), pick(rnd, vocab));
  }
  add('toobig-by-line-patience-fallback', lines(...a), lines(...b));
}
{
  // Inner fragments: the first three changed lines are too big for the by-word and by-char comparison,
  // after MAX_BAD_LINES failures the remaining (small) changes are not compared at all.
  const rnd = mulberry32(303);
  const vocab = Array.from({ length: 2000 }, (_, i) => 'w' + i.toString(36));
  const longLine = (): string => Array.from({ length: 16000 }, () => pick(rnd, vocab)).join(' ');
  const a: string[] = [];
  const b: string[] = [];
  a.push('small change before: foo bar');
  b.push('small change before: foo baz');
  a.push('anchor line start');
  b.push('anchor line start');
  for (let i = 0; i < 3; i++) {
    a.push(longLine());
    b.push(longLine());
    a.push('anchor line number ' + i);
    b.push('anchor line number ' + i);
  }
  a.push('small change after: one two three');
  b.push('small change after: one 2 three');
  a.push('anchor line end');
  b.push('anchor line end');
  a.push('second small change: x y z');
  b.push('second small change: x q z');
  add('toobig-inner-max-bad-lines', lines(...a), lines(...b));
}

//
// Fuzz: code-like lines with random edits
//

function mutateLines(rnd: () => number, a: readonly string[], rate: number): string[] {
  const b: string[] = [];
  for (let i = 0; i < a.length; i++) {
    const line = a[i];
    if (rnd() >= rate) {
      b.push(line);
      continue;
    }
    switch (int(rnd, 12)) {
      case 0: break; // delete
      case 1: b.push(codeLine(rnd, IDS), line); break; // insert before
      case 2: b.push(line, line); break; // duplicate
      case 3: b.push('  ' + line); break; // indent
      case 4: b.push(line.trimStart()); break; // unindent
      case 5: b.push(line + pick(rnd, [' ', '\t', '  ', ';'])); break; // trailing
      case 6: b.push(line.replace(/[a-z]+/, pick(rnd, IDS))); break; // replace first word
      case 7: b.push(line.replace(/[(),;.]/, pick(rnd, ['(', ')', ',', ';', '.', ' ', '']))); break; // punctuation
      case 8: b.push(line.replace(/ /g, pick(rnd, ['  ', '\t', '']))); break; // inner whitespace
      case 9: b.push('', line); break; // blank line before
      case 10: if (i + 1 < a.length) { b.push(a[i + 1], line); i++; } else b.push(line); break; // swap
      default: b.push(line.split(' ').reverse().join(' ')); break; // reorder words
    }
  }
  return b;
}

for (let seed = 1; seed <= 45; seed++) {
  const rnd = mulberry32(1000 + seed);
  const count = [8, 20, 45, 90, 180, 400][seed % 6];
  const vocab = IDS.slice(0, 4 + (seed % 5) * 4);
  const a: string[] = [];
  for (let i = 0; i < count; i++) a.push(codeLine(rnd, vocab));
  const b = mutateLines(rnd, a, [0.05, 0.15, 0.3, 0.6][seed % 4]);
  const eolA = seed % 3 === 0 ? '' : '\n';
  const eolB = seed % 5 === 0 ? '' : '\n';
  add('fuzz-lines-' + seed, a.join('\n') + eolA, b.join('\n') + eolB);
}

//
// Fuzz: tokens of many scripts, punctuation and whitespace
//

const TOKENS = ['foo', 'bar', 'Baz', 'qux_1', 'x', 'y2', '42', '3.14', 'שלום', 'עולם', 'מִלָּה', 'привет', 'мир', '中', '文', '字', '日本', 'ひら', 'カタ', 'ไทย', '😀', '🎉', '👍🏽',
  'é', 'é', 'ß', 'İ', '１２', 'ａｂ', ' ', ' ', '​', '　', '(', ')', '[', ']', '{', '}', '<', '>', ',', '.', ';', ':', '!', '?', '+', '-', '*',
  '/', '=', '==', '->', '"', "'", '`', '_', '#', '@', '&', '|', '~', '^', '%', '$', '\\', ' ', ' ', ' ', '  ', '\t'];

function tokenLine(rnd: () => number): string {
  const n = int(rnd, 14);
  let s = pick(rnd, ['', '', '  ', '\t', '    ']);
  for (let i = 0; i < n; i++) {
    s += pick(rnd, TOKENS);
    if (rnd() < 0.5) s += ' ';
  }
  return s;
}

function mutateTokens(rnd: () => number, line: string): string {
  const chars = Array.from(line);
  const edits = 1 + int(rnd, 3);
  for (let e = 0; e < edits; e++) {
    const at = int(rnd, chars.length + 1);
    switch (int(rnd, 5)) {
      case 0: chars.splice(at, 0, pick(rnd, TOKENS)); break;
      case 1: chars.splice(at, 1); break;
      case 2: chars.splice(at, 1, pick(rnd, TOKENS)); break;
      case 3: chars.splice(at, 0, pick(rnd, [' ', '\t', '  '])); break;
      default: chars.splice(at, 2, ...chars.slice(at, at + 2).reverse()); break;
    }
  }
  return chars.join('');
}

for (let seed = 1; seed <= 35; seed++) {
  const rnd = mulberry32(2000 + seed);
  const count = [3, 10, 30, 80, 200][seed % 5];
  const a: string[] = [];
  for (let i = 0; i < count; i++) a.push(tokenLine(rnd));
  const rate = [0.1, 0.3, 0.7][seed % 3];
  const b: string[] = [];
  for (const line of a) {
    const r = rnd();
    if (r >= rate) b.push(line);
    else if (r < rate * 0.1) continue;
    else if (r < rate * 0.2) b.push(tokenLine(rnd), line);
    else b.push(mutateTokens(rnd, line));
  }
  add('fuzz-tokens-' + seed, a.join('\n') + (seed % 2 ? '\n' : ''), b.join('\n') + (seed % 3 ? '\n' : ''));
}

// Single-line pairs: by-word and by-char on one changed line without any line structure.
for (let seed = 1; seed <= 20; seed++) {
  const rnd = mulberry32(3000 + seed);
  let a = '';
  const n = 5 + int(rnd, 60);
  for (let i = 0; i < n; i++) a += pick(rnd, TOKENS) + (rnd() < 0.4 ? ' ' : '');
  let b = a;
  for (let i = 0; i < 1 + (seed % 6); i++) b = mutateTokens(rnd, b);
  add('fuzz-single-line-' + seed, a, b);
}

console.log(`${counter} cases written to ${out}`);
