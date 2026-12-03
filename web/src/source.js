// Source mode: the same app.text in CodeMirror, editable. Switching modes keeps
// the place: the element selected in the page becomes the cursor here, and the
// element under the cursor is selected in the page when going back.
import { EditorView, basicSetup } from 'codemirror'
import { EditorState, Compartment } from '@codemirror/state'
import { html } from '@codemirror/lang-html'
import { oneDark } from '@codemirror/theme-one-dark'

import { elementAtRange, headingBefore, lineOf } from '../../html-core/index.mjs'
import { $ } from './dom.js'
import { app } from './state.js'
import { isDark } from './prefs.js'

export function createSource(ctx) {
  let view = null
  let editedHere = false
  const theme = new Compartment()
  const readOnly = new Compartment()

  function ensure() {
    if (view) return view
    view = new EditorView({
      parent: $('#source'),
      state: EditorState.create({
        doc: app.text ?? '',
        extensions: [
          basicSetup,
          html(),
          EditorView.lineWrapping,
          theme.of(isDark() ? oneDark : []),
          readOnly.of(EditorState.readOnly.of(!!app.readOnly)),
          EditorView.updateListener.of((u) => {
            if (!u.docChanged || setting) return
            app.text = u.state.doc.toString()
            editedHere = true
            ctx.files.scheduleDirtyCheck()
          }),
        ],
      }),
    })
    addEventListener('mir-theme', () => view.dispatch({ effects: theme.reconfigure(isDark() ? oneDark : []) }))
    return view
  }

  let setting = false
  function load(text) {
    if (!view) return
    view.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(!!app.readOnly)) })
    if (view.state.doc.toString() === text) return
    setting = true
    try {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
    } finally {
      setting = false
    }
  }

  const shown = () => !$('#source').hidden

  function toggle(show = !shown()) {
    if (show === shown()) return
    const src = $('#source')
    if (show) {
      ctx.quote.close()
      src.hidden = false
      $('#editor').hidden = true
      const v = ensure()
      load(app.text ?? '')
      editedHere = false
      const at = app.selectedInfo?.entry?.start
      if (at != null && at <= v.state.doc.length) {
        v.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'center' }) })
      }
      v.focus()
    } else {
      src.hidden = true
      $('#editor').hidden = false
      const head = view?.state.selection.main.head
      if (editedHere) {
        editedHere = false
        ctx.editor.refreshPreview()
      }
      if (head != null && app.text) {
        const e = elementAtRange(ctx.editor.indexFor().index, head, head)
        if (e && e.tag !== 'body') ctx.editor.selectLoc(e.loc)
      }
    }
    $('#btn-source').classList.toggle('on', show)
    $('#btn-source').setAttribute('aria-pressed', String(show))
  }

  // A quote from the source: the selected text, its exact lines.
  function selection() {
    if (!view || !shown()) return null
    const { from, to } = view.state.selection.main
    if (from === to) return null
    const text = view.state.sliceDoc(from, to)
    if (!text.trim()) return null
    const { index, starts } = ctx.editor.indexFor()
    const a = lineOf(starts, from)
    const b = lineOf(starts, Math.max(from, to - 1))
    const e = elementAtRange(index, from, to)
    const r = view.coordsAtPos(from)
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

  return { toggle, load, selection, shown, revealLines, render: () => load(app.text ?? '') }
}
