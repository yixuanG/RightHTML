// Source mode: the same app.text in CodeMirror, editable. Switching modes keeps
// the place: the element selected in the page becomes the cursor here, and the
// element under the cursor is selected in the page when going back.
import { EditorView, basicSetup } from 'codemirror'
import { Annotation, EditorState, Compartment, Transaction } from '@codemirror/state'
import { html } from '@codemirror/lang-html'
import { oneDark } from '@codemirror/theme-one-dark'

import { elementAtRange, headingBefore, lineOf, lineStarts } from '../../html-core/index.mjs'
import { lineChanges } from './diff.js'
import { $ } from './dom.js'
import { app } from './state.js'
import { t } from './i18n.js'
import { isDark } from './prefs.js'

// CodeMirror stores each line break as one position. The source may contain
// two-character CRLF breaks, including in otherwise LF files.
function sourceOffset(doc, offset, starts) {
  const line = doc.lineAt(offset)
  return starts[line.number - 1] + offset - line.from
}

function editorOffset(doc, offset, starts) {
  const number = lineOf(starts, offset)
  return doc.line(number).from + offset - starts[number - 1]
}

function applySourceChanges(source, update) {
  const starts = lineStarts(source)
  const newline = source.match(/\r\n?|\n/)?.[0] ?? '\n'
  let text = ''
  let end = 0
  update.changes.iterChanges((from, to, _newFrom, _newTo, inserted) => {
    const start = sourceOffset(update.startState.doc, from, starts)
    text += source.slice(end, start) + inserted.sliceString(0, inserted.length, newline)
    end = sourceOffset(update.startState.doc, to, starts)
  })
  return text + source.slice(end)
}

// A change that comes from the editor (both sides kept, an undo), not from typing here.
const fromOutside = Annotation.define()

export function createSource(ctx) {
  let view = null
  let loadedPath = null
  let editedHere = false
  let leaving = false
  const theme = new Compartment()
  const readOnly = new Compartment()

  function sourceState(text) {
    loadedPath = app.path
    return EditorState.create({
      doc: text,
      extensions: [
        basicSetup,
        html(),
        EditorView.lineWrapping,
        theme.of(isDark() ? oneDark : []),
        readOnly.of(EditorState.readOnly.of(!!app.readOnly)),
        EditorView.updateListener.of((u) => {
          if (u.docChanged || u.selectionSet) queueMicrotask(place)
          if (!u.docChanged || u.transactions.some((tr) => tr.annotation(fromOutside))) return
          app.text = applySourceChanges(app.text ?? '', u)
          editedHere = true
          ctx.files.scheduleDirtyCheck()
        }),
      ],
    })
  }

  function ensure() {
    if (view) return view
    view = new EditorView({ parent: $('#source'), state: sourceState(app.text ?? '') })
    addEventListener('mir-theme', () => view.dispatch({ effects: theme.reconfigure(isDark() ? oneDark : []) }))
    return view
  }

  function load(text) {
    if (!view) return
    if (loadedPath !== app.path || !view.state.doc.eq(view.state.toText(text))) {
      // Replaced source has a different history, even if the new file is identical.
      view.setState(sourceState(text))
      editedHere = false
    } else if (view.state.readOnly !== !!app.readOnly) {
      view.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(!!app.readOnly)) })
    }
  }

  const shown = () => !$('#source').hidden

  // The same file with other content: only the lines that differ change, so the cursor,
  // the place and the undo history stay.
  function render() {
    if (!view || loadedPath !== app.path) return load(app.text ?? '')
    const changes = lineChanges(view.state.doc.toString(), view.state.toText(app.text ?? '').toString())
    if (changes.length) view.dispatch({ changes, annotations: [fromOutside.of(true), Transaction.addToHistory.of(false)] })
  }

  // Where the cursor is, in the title bar and the outline.
  function place() {
    if (!view || !shown()) return
    const { head } = view.state.selection.main
    const line = view.state.doc.lineAt(head)
    const s = $('#selinfo')
    s.hidden = false
    s.textContent = t('source.at', { line: line.number, col: head - line.from + 1 })
    ctx.outline.at(sourceOffset(view.state.doc, head, lineStarts(app.text ?? '')))
  }

  async function toggle(show = !shown()) {
    if (show === shown() || leaving) return
    const src = $('#source')
    if (show) {
      const ended = ctx.editor.finish()
      if (ctx.editor.typing()) await ended
      if (shown()) return
      ctx.editor.cancelConsent()
      ctx.quote.close()
      src.hidden = false
      $('#editor').hidden = true
      const v = ensure()
      load(app.text ?? '')
      editedHere = false
      const start = app.selectedInfo?.entry?.start
      if (start != null && start <= app.text.length) {
        const at = editorOffset(v.state.doc, start, lineStarts(app.text))
        v.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'center' }) })
      }
      v.focus()
    } else {
      if (editedHere) {
        const path = app.path
        leaving = true
        try {
          // Keep the source visible while the preview still refers to the previous file revision.
          await ctx.files.save({ quiet: true })
        } finally {
          leaving = false
        }
        if (path !== app.path || app.pendingDisk || ctx.editor.hasLocalEdits()) return
        editedHere = false
        ctx.editor.refreshPreview()
      }
      src.hidden = true
      $('#editor').hidden = false
      const head = view && sourceOffset(view.state.doc, view.state.selection.main.head, lineStarts(app.text))
      if (head != null && app.text) {
        const e = elementAtRange(ctx.editor.indexFor().index, head, head)
        if (e && e.tag !== 'body') ctx.editor.selectLoc(e.loc)
      }
    }
    $('#btn-source').classList.toggle('on', show)
    $('#btn-source').setAttribute('aria-pressed', String(show))
    $('#btn-source').title = t(show ? 'source.back' : 'source.view')
    ctx.editor.showMode()
    place()
  }

  // A quote from the source: the selected text, its exact lines.
  function selection() {
    if (!view || !shown()) return null
    const { from: start, to: end } = view.state.selection.main
    if (start === end) return null
    const { index, starts } = ctx.editor.indexFor()
    const from = sourceOffset(view.state.doc, start, starts)
    const to = sourceOffset(view.state.doc, end, starts)
    const text = app.text.slice(from, to)
    if (!text.trim()) return null
    const a = lineOf(starts, from)
    const b = lineOf(starts, Math.max(from, to - 1))
    const e = elementAtRange(index, from, to)
    const r = view.coordsAtPos(start)
    return {
      kind: 'source',
      text,
      lines: a === b ? `${a}` : `${a}-${b}`,
      heading: e ? headingBefore(index, e) : undefined,
      rect: r ? { left: r.left, top: r.top, width: 0, height: r.bottom - r.top } : null,
      inShell: true,
    }
  }

  function revealLines(a, b = a) {
    const v = ensure()
    const line = v.state.doc.line(Math.min(Math.max(1, a), v.state.doc.lines))
    const last = v.state.doc.line(Math.min(Math.max(a, b), v.state.doc.lines))
    v.dispatch({ selection: { anchor: line.from, head: last.to }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) })
  }

  return { toggle, load, selection, shown, revealLines, focus: () => view?.focus(), render }
}
