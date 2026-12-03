import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lcsMatch, pairEdited, mergeLines, lineDiff, quoteLines, codeBlockLines, tableRowLines, splitFrontmatter } from '../web/src/preserve.js'

test('pairEdited pairs edited blocks between LCS anchors', () => {
  const base = ['a', 'b', 'c', 'd']
  const cur = ['a', 'B', 'c', 'd']
  const m = lcsMatch(base, cur)
  assert.deepEqual([...pairEdited(m, base.length, cur.length)], [[1, 1]])
})

test('pairEdited leaves inserted blocks unpaired', () => {
  const base = ['a', 'c']
  const cur = ['a', 'new', 'c']
  const m = lcsMatch(base, cur)
  assert.equal(pairEdited(m, base.length, cur.length).size, 0)
})

test('pairEdited pairs in order when a gap has more current blocks', () => {
  const base = ['a', 'b', 'z']
  const cur = ['a', 'B1', 'B2', 'z']
  const m = lcsMatch(base, cur)
  assert.deepEqual([...pairEdited(m, base.length, cur.length)], [[1, 1]])
})

test('mergeLines keeps untouched nested list lines byte-for-byte', () => {
  const orig = '* 第一项\n* 第二项\n    * 嵌套项'
  const baseSer = '* 第一项\n* 第二项\n  * 嵌套项'
  const curSer = '* 第一项\n* 第二项（改）\n  * 嵌套项'
  assert.equal(mergeLines(orig, baseSer, curSer), '* 第一项\n* 第二项（改）\n    * 嵌套项')
})

test('mergeLines keeps the original list marker on an edited line', () => {
  const orig = '- one\n- two'
  const baseSer = '* one\n* two'
  const curSer = '* one\n* two!'
  assert.equal(mergeLines(orig, baseSer, curSer), '- one\n- two!')
})

test('mergeLines keeps ordered and quote prefixes', () => {
  assert.equal(mergeLines('1)  first\n2)  second', '1. first\n2. second', '1. first\n2. second x'), '1)  first\n2)  second x')
  assert.equal(mergeLines('>  quoted', '> quoted', '> quoted!'), '>  quoted!')
})

test('mergeLines falls back when line counts differ', () => {
  const orig = '* a\n\n* b'
  const baseSer = '* a\n* b'
  const curSer = '* a\n* b!'
  assert.equal(mergeLines(orig, baseSer, curSer), curSer)
})

test('mergeLines gives a new list item the siblings\' original bullet', () => {
  assert.equal(mergeLines('- a\n- b', '* a\n* b', '* a\n* b\n* c'), '- a\n- b\n- c')
})

test('mergeLines gives a new nested item the original nested indent', () => {
  assert.equal(mergeLines('* a\n    * b', '* a\n  * b', '* a\n  * b\n  * c'), '* a\n    * b\n    * c')
})

test('mergeLines leaves a new unprefixed line as serialized', () => {
  assert.equal(mergeLines('- a', '* a', '* a\n\n  more'), '- a\n\n  more')
})

test('lineDiff marks additions and deletions', () => {
  const rows = lineDiff('x\ny\nz', 'x\nY\nz')
  assert.deepEqual(rows.map((r) => r.t + r.s), [' x', '+Y', '-y', ' z'])
})

test('mergeLines uses the exact editor text inside a fenced code block', () => {
  const orig = '```python\ndef f():\n    return 1\n```'
  const ser = '```python\ndef f():\n    return 1\n```'
  const cur = '```python\ndef f():\n    x = 2\n    return 1\n```'
  assert.equal(mergeLines(orig, ser, cur), cur)
})

test('mergeLines keeps the bullet when a task item is ticked', () => {
  const orig = '- [ ] a\n- [ ] b'
  const ser = '* [ ] a\n* [ ] b'
  assert.equal(mergeLines(orig, ser, '* [ ] a\n* [x] b'), '- [ ] a\n- [x] b')
})

test('mergeLines gives a new ticked task item the siblings\' bullet', () => {
  assert.equal(mergeLines('- [ ] a', '* [ ] a', '* [ ] a\n* [x] b'), '- [ ] a\n- [x] b')
})

test('splitFrontmatter keeps a BOM in the prefix so body offsets line up', () => {
  const src = '﻿# 标题\n\n正文\n'
  const { fm, body } = splitFrontmatter(src)
  assert.equal(fm, '﻿')
  assert.equal(body, '# 标题\n\n正文\n')
  assert.equal(fm + body, src)
})

test('splitFrontmatter handles BOM + frontmatter', () => {
  const src = '﻿---\ntitle: x\n---\n# H\n'
  const { fm, body } = splitFrontmatter(src)
  assert.equal(fm, '﻿---\ntitle: x\n---\n')
  assert.equal(body, '# H\n')
})

test('splitFrontmatter closes an empty frontmatter on the very next line', () => {
  const src = '---\n---\n正文\n\n---\n\n更多\n'
  const { fm, body } = splitFrontmatter(src)
  assert.equal(fm, '---\n---\n')
  assert.equal(body, '正文\n\n---\n\n更多\n')
})

test('splitFrontmatter leaves a document without frontmatter alone', () => {
  assert.deepEqual(splitFrontmatter('# H\n\n---\n\nx\n'), { fm: '', body: '# H\n\n---\n\nx\n' })
})

test('quoteLines counts the closing fence of a code block the selection ends with', () => {
  for (const eol of ['\n', '\r\n']) {
    for (const tail of ['', eol]) {
      const lines = ['# T', '', 'intro words', '', '```js', 'const a = 1', '```', '', '```mermaid', 'graph TD', 'A-->B', '```']
      const text = lines.join(eol) + tail
      const at = (n) => lines.slice(0, n - 1).join(eol).length + (n > 1 ? eol.length : 0)
      // one block from "intro words" to the end of the file
      const out = { text, blocks: [[at(3), text.length]] }
      const quote = lines.slice(2).join('\n')
      assert.equal(quoteLines(out, 0, 0, quote), '3-12', JSON.stringify([eol, tail]))
      // a selection that stops inside the diagram does not reach the fence
      const partial = quote.replace('A-->B', 'A-') // The serializer still closes its fence.
      assert.equal(quoteLines(out, 0, 0, partial, false), '3-11')
    }
  }
})

test('codeBlockLines finds the fences and the first code line of a block', () => {
  const text = '# T\n\n```js\nconst a = 1\nconst b = 2\n```\n\ntail\n'
  const out = { text, blocks: [[0, 3], [5, 38], [40, 44]] }
  assert.equal(text.slice(5, 38), '```js\nconst a = 1\nconst b = 2\n```')
  assert.deepEqual(codeBlockLines(out, 1, 'const a = 1\nconst b = 2'), { open: 3, first: 4, close: 6 })
  assert.equal(codeBlockLines(out, 1, 'something else'), undefined)
  assert.equal(codeBlockLines(out, 2, 'tail'), undefined)
  const open = { text: '```\nx\n', blocks: [[0, 6]] }
  assert.deepEqual(codeBlockLines(open, 0, 'x'), { open: 1, first: 2, close: 0 })
})

test('quoteLines takes exact lines over the ones it would guess', () => {
  const text = '```js\nconst a = 1\nconst b = 2\nconst c = 3\n```\n'
  const out = { text, blocks: [[0, text.length - 1]] }
  // The serializer wraps a partial selection in fences of its own.
  assert.equal(quoteLines(out, 0, 0, '```js\nconst b = 2\n```', false, { start: 3, end: 3 }), '3')
  assert.equal(quoteLines(out, 0, 0, '```js\nconst c = 3\n```', true, { start: 4, end: 4 }), '4')
})

test('quoteLines keeps a selection inside a table to its own rows', () => {
  const text = 'intro\n\n| Color | Fruit |\n| ----- | ----- |\n| Red | Apple |\n| Blue | Plum |\n'
  const out = { text, blocks: [[0, 5], [7, text.length - 1]] }
  assert.equal(quoteLines(out, 1, 1, '| Color |\n| ----- |'), '3')
  assert.equal(quoteLines(out, 1, 1, '| Apple |\n| ----- |'), '5')
  assert.equal(quoteLines(out, 1, 1, text.slice(7).trim()), '3-6')
})

test('codeBlockLines reads fences behind list and quote markers and stripped indentation', () => {
  const block = (text) => ({ text, blocks: [[0, text.length]] })
  assert.deepEqual(codeBlockLines(block('- item\n\n  ```js\n  a\n  b\n  ```\n'), 0, 'a\nb'), { open: 3, first: 4, close: 6 })
  assert.deepEqual(codeBlockLines(block('> ```js\n> a\n> b\n> ```\n'), 0, 'a\nb'), { open: 1, first: 2, close: 4 })
  assert.deepEqual(codeBlockLines(block('  ~~~\n  a\n\n  b\n  ~~~\n'), 0, 'a\n\nb'), { open: 1, first: 2, close: 5 })
  assert.deepEqual(codeBlockLines(block('````\n```\nx\n```\n````\n'), 0, '```\nx\n```'), { open: 1, first: 2, close: 5 })
  assert.deepEqual(codeBlockLines(block('```js\r\na\r\nb\r\n```\r\n'), 0, 'a\nb'), { open: 1, first: 2, close: 4 })
  const two = block('- one\n  ```\n  a\n  ```\n- two\n  ```\n  b\n  ```\n')
  assert.deepEqual(codeBlockLines(two, 0, 'b', 1), { open: 6, first: 7, close: 8 })
  assert.equal(codeBlockLines(two, 0, 'b', 0), undefined)
  assert.deepEqual(codeBlockLines(block('```\n```\n'), 0, ''), { open: 1, first: 2, close: 2 })
})

test('tableRowLines gives each row its line and skips the delimiter row', () => {
  const text = 'intro\n\n| N | S |\n|:--|--:|\n| A | Active |\n| B | Active |\n'
  const out = { text, blocks: [[0, 5], [7, text.length - 1]] }
  assert.deepEqual(tableRowLines(out, 1, 3), [3, 5, 6])
  assert.equal(tableRowLines(out, 1, 4), undefined)
  assert.equal(tableRowLines(out, 0, 1), undefined)
})

test('codeBlockLines gives no answer when the block count and the fences disagree', () => {
  const text = '- a\n\n      ind = 1\n\n- b\n  ```js\n  same = 1\n  ```\n- c\n  ```js\n  same = 1\n  ```\n'
  const out = { text, blocks: [[0, text.length]] }
  assert.equal(codeBlockLines(out, 0, 'same = 1', 1, 3), undefined)
  assert.deepEqual(codeBlockLines(out, 0, 'same = 1', 1, 2), { open: 10, first: 11, close: 12 })
})
