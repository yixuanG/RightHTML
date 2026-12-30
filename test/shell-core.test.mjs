// The parts both editors share that need no browser: undo history, keeping both sides of
// a conflict, the diff view, the outline.
import assert from 'node:assert/strict'
import test from 'node:test'

import { indexElements } from '../html-core/index.mjs'
import { diffView, lineChanges } from '../web/src/diff.js'
import { headingAt, headings } from '../web/src/headings.js'
import { createEditHistory } from '../web/src/history.js'
import { mergeEdits } from '../web/src/merge.js'

const PAGE = ['<h1>Title</h1>', '<p>one</p>', '<p>two</p>', '<p>three</p>', '<p>four</p>', ''].join('\n')

test('undo and redo walk the same edits', () => {
  const h = createEditHistory(3)
  const texts = ['a', 'b', 'c', 'd', 'e']
  for (let i = 1; i < texts.length; i++) h.push({ before: texts[i - 1], after: texts[i] })
  let now = 'e'
  for (const want of ['d', 'c', 'b']) assert.equal((now = h.step(false, now).before), want)
  assert.equal(h.step(false, now), null, 'only the last edits are kept')
  assert.equal((now = h.step(true, now).after), 'c')
  h.push({ before: 'c', after: 'x' })
  assert.equal(h.canRedo(), false, 'a new edit drops what was undone')
  assert.equal(h.step(false, 'changed on disk'), 'changed')
  assert.equal(h.canUndo(), false)
  // an undo that no longer fits the text leaves the edits already taken back
  const over = createEditHistory()
  over.push({ before: 'a', after: 'b' })
  over.push({ before: 'c', after: 'd' }) // 'b' became 'c' on disk
  assert.equal(over.step(false, 'd').before, 'c')
  assert.equal(over.step(false, 'c'), 'changed')
  assert.equal(over.canUndo(), false)
  assert.equal(over.step(true, 'c').after, 'd')
  const small = createEditHistory(50, 10)
  for (const [before, after] of [['', '1234'], ['1234', '12345678'], ['12345678', 'x']]) small.push({ before, after })
  assert.equal(small.step(false, 'x').before, '12345678')
  assert.equal(small.step(false, '12345678').before, '1234')
  assert.equal(small.step(false, '1234'), null, 'large texts keep fewer edits')
})

test('edits in different places are both kept', () => {
  const mine = PAGE.replace('one', 'one, edited')
  const disk = PAGE.replace('<p>three</p>', '<p>three, by the AI</p>\n<ul><li>new</li></ul>')
  const both = PAGE.replace('one', 'one, edited').replace('<p>three</p>', '<p>three, by the AI</p>\n<ul><li>new</li></ul>')
  assert.equal(mergeEdits(PAGE, mine, disk), both)
  assert.equal(mergeEdits(PAGE, disk, mine), both)
  assert.equal(mergeEdits(PAGE, mine, mine), mine)
  assert.equal(mergeEdits(PAGE, PAGE, disk), disk)
  assert.equal(mergeEdits(PAGE, mine, PAGE), mine)
})

test('a line both changed, or lines side by side, are for the person', () => {
  assert.equal(mergeEdits(PAGE, PAGE.replace('two', 'mine'), PAGE.replace('two', 'theirs')), null)
  assert.equal(mergeEdits(PAGE, PAGE.replace('two', 'mine'), PAGE.replace('three', 'theirs')), null)
  assert.equal(mergeEdits(PAGE, PAGE.replace('two', 'mine'), PAGE.replace('<p>two</p>\n', '')), null)
  assert.equal(mergeEdits(PAGE, PAGE.replace('two', 'mine'), ''), null)
  const oneLine = PAGE.replaceAll('\n', '')
  assert.equal(mergeEdits(oneLine, oneLine.replace('one', '1'), oneLine.replace('four', '4')), null)
})

test('one element changed on both sides is not merged, however far apart the lines are', () => {
  const long = ['<main>', '<p>', 'first line', 'second line', 'third line', 'fourth line', '</p>', '<p>other</p>', '<p>last</p>', '</main>', ''].join('\n')
  assert.equal(mergeEdits(long, long.replace('first', '1st'), long.replace('fourth', '4th')), null)
  assert.equal(mergeEdits(long, long.replace('first', '1st'), long.replace('last', 'final')), long.replace('first', '1st').replace('last', 'final'))
  // an element taken out here, and a line added there
  assert.equal(mergeEdits(long, long.replace('<p>last</p>\n', ''), long.replace('first line', 'the first line')), long.replace('<p>last</p>\n', '').replace('first line', 'the first line'))
  // two rules of one style sheet
  const css = '<style>\n.a{color:red}\n.b{color:red}\n.c{color:red}\n</style>\n<p>x</p>\n'
  assert.equal(mergeEdits(css, css.replace('.a{color:red}', '.a{color:blue}'), css.replace('.c{color:red}', '')), css.replace('.a{color:red}', '.a{color:blue}').replace('.c{color:red}', ''))
})

test('a merge that would change the page around it is refused', () => {
  // the AI leaves a comment open: what is typed below would vanish into it
  const disk = PAGE.replace('<h1>Title</h1>', '<h1>Title</h1><!--')
  assert.equal(mergeEdits(PAGE, PAGE.replace('<p>four</p>', '<p>four</p><p>five</p>'), disk), null)
})

test('CRLF files merge without touching the line ends', () => {
  const crlf = PAGE.replaceAll('\n', '\r\n')
  assert.equal(mergeEdits(crlf, crlf.replace('one', '1'), crlf.replace('four', '4')), crlf.replace('one', '1').replace('four', '4'))
})

test('the diff view counts changes and folds the rest', () => {
  const long = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')
  const { rows, hunks } = diffView(long, long.replace('line 3\n', 'line three\n').replace('line 20\n', ''))
  assert.equal(hunks, 2)
  assert.deepEqual(rows.filter((r) => r.t === '+' || r.t === '-').map((r) => r.t + r.s), ['-line 3', '+line three', '-line 20'])
  assert.equal(rows.filter((r) => r.t === 'gap').length, 3)
})

test('line changes turn one text into the other', () => {
  const apply = (text, changes) => {
    let out = ''
    let at = 0
    for (const c of changes) {
      assert.ok(c.from >= at && c.to >= c.from)
      out += text.slice(at, c.from) + c.insert
      at = c.to
    }
    return out + text.slice(at)
  }
  const texts = ['', 'a', 'a\n', 'a\nb\nc', 'a\nx\nc', 'b\nc', 'a\nb', '\n\na\nb\nc\nd\n', 'c\na', 'x\na\nb\ny\nc\nz']
  for (const a of texts) for (const b of texts) assert.equal(apply(a, lineChanges(a, b)), b, JSON.stringify([a, b]))
  assert.deepEqual(lineChanges('a\nb\nc', 'a\nb\nc'), [])
})

test('the outline nests from the highest heading and knows where one is', () => {
  const src = '<h2>A</h2><p>x</p><h3> B <i>b</i></h3><p>y</p><h2></h2>'
  const items = headings(indexElements(src))
  assert.deepEqual(items.map((i) => [i.text, i.depth]), [['A', 0], ['B b', 1]])
  assert.equal(headingAt(items, src.indexOf('<p>y')), src.indexOf('<h3'))
  assert.equal(headingAt(items, null), null)
  assert.deepEqual(headings(indexElements('<p>a</p>')), [])
})
