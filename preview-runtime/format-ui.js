// The formatting controls drawn over the page, in the runtime's shadow root: a bar on
// selected text (bold, italic, ..., link), the selected element's label (a button), and
// the properties panel it opens. They live in the page, not in the editor around it, so
// the text selection and the open edit survive a click on them.
//
// This file only draws and reports what the person did. `rt` (runtime.js) edits the
// text, asks the shell for every write and says what may be done. Handlers take trusted
// events only: a page script can reach an open shadow root.
//
// This file is concatenated with runtime.js (see bundle.mjs) and runs in its scope.
// eslint-disable-next-line no-unused-vars
function createFormatUi(rt) {
  let strings = {}
  const t = (key) => strings[key] ?? key
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform)
  const combo = (k, shift = false) => (MAC ? `${shift ? '⇧' : ''}⌘${k}` : `Ctrl+${shift ? 'Shift+' : ''}${k}`)

  // ---------- small DOM helpers ----------
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag)
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue
      if (k.startsWith('on')) el.addEventListener(k.slice(2), (e) => e.isTrusted && v(e))
      else el.setAttribute(k, v === true ? '' : v)
    }
    el.append(...kids.filter((x) => x != null && x !== false))
    return el
  }
  const SVG = 'http://www.w3.org/2000/svg'
  function icon(...paths) {
    const s = document.createElementNS(SVG, 'svg')
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v)
    for (const d of paths) {
      const p = document.createElementNS(SVG, 'path')
      p.setAttribute('d', d)
      s.append(p)
    }
    return s
  }
  const ICONS = {
    ai: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z', 'M19 16v4M17 18h4'],
    bold: ['M7 5h6a3.5 3.5 0 0 1 0 7H7z', 'M7 12h7a3.5 3.5 0 0 1 0 7H7z'],
    italic: ['M10 5h8M6 19h8M14 5l-4 14'],
    underline: ['M7 4v7a5 5 0 0 0 10 0V4', 'M5 20h14'],
    strike: ['M4 12h16', 'M16.5 7.5C16 5.6 14.300 4.500 12 4.500c-2.600 0-4.500 1.300-4.500 3.400 0 1 .4 1.700 1.100 2.300', 'M7.500 16c.4 2.100 2.200 3.500 4.700 3.500 2.700 0 4.600-1.300 4.600-3.500 0-.6-.1-1-.3-1.500'],
    code: ['M8 7l-5 5 5 5', 'M16 7l5 5-5 5'],
    link: ['M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1', 'M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1'],
    close: ['M6 6l12 12M18 6L6 18'],
    reset: ['M4 5v5h5', 'M4.600 14a8 8 0 1 0 1.500-7.500L4 10'],
    left: ['M4 6h16M4 12h10M4 18h13'],
    center: ['M4 6h16M7 12h10M5.500 18h13'],
    right: ['M4 6h16M10 12h10M7 18h13'],
    up: ['M12 19V5M6 11l6-6 6 6'],
    down: ['M12 5v14M6 13l6 6 6-6'],
    copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
    remove: ['M4 7h16M9 7V4h6v3M6.500 7l1 13h9l1-13M10 11v5M14 11v5'],
  }

  const CSS = `
    .ui{position:fixed;inset:0;pointer-events:none;font:13px/1.4 -apple-system,BlinkMacSystemFont,'PingFang SC','Segoe UI',sans-serif;color:var(--fg,#1f2328);-webkit-user-select:none;user-select:none}
    .ui *{box-sizing:border-box}
    .ui [hidden]{display:none!important}
    .pop{position:fixed;pointer-events:auto;background:var(--bg,#fff);border:1px solid var(--line,rgba(0,0,0,.14));box-shadow:0 8px 24px rgba(0,0,0,.18),0 1px 3px rgba(0,0,0,.12)}
    button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer}
    button:disabled{opacity:.38;cursor:default}
    input{font:inherit;color:inherit;background:var(--bg,#fff);border:1px solid var(--line,rgba(0,0,0,.2));border-radius:6px;padding:0 8px;height:28px;min-width:0;width:100%;outline:none;-webkit-user-select:text;user-select:text}
    :focus-visible{outline:2px solid var(--accent,#2563eb);outline-offset:1px}
    input:focus{border-color:var(--accent,#2563eb);outline:1px solid var(--accent,#2563eb);outline-offset:0}

    .bar{border-radius:9px;padding:3px;max-width:calc(100vw - 16px)}
    .bar .row{display:flex;flex-wrap:wrap;align-items:center;gap:1px}
    .bar button.m{width:30px;height:30px;border-radius:6px;display:grid;place-items:center;position:relative}
    .bar button.m:not(:disabled):hover{background:var(--hover,rgba(0,0,0,.07))}
    .bar button[aria-pressed=true]{background:var(--on,rgba(37,99,235,.16));color:var(--accent,#2563eb)}
    .bar button[aria-pressed=mixed]::after{content:'';position:absolute;bottom:3px;width:10px;height:2px;border-radius:1px;background:var(--accent,#2563eb)}
    .bar .ai{display:flex;align-items:center;gap:5px;height:30px;padding:0 9px;border-radius:6px;white-space:nowrap}
    .bar .ai:hover{background:var(--hover,rgba(0,0,0,.07))}
    .bar .sep{width:1px;height:18px;margin:0 4px;background:var(--line,rgba(0,0,0,.14))}
    .bar .why{padding:0 10px 0 2px;color:var(--fg2,#667);font-size:12px;white-space:nowrap}
    .bar .url{display:flex;gap:4px;padding:3px;width:min(300px,calc(100vw - 24px))}
    .btn{height:28px;padding:0 10px;border-radius:6px;white-space:nowrap}
    .btn.main{background:var(--action,#171717);color:var(--onAction,#fff)}
    .btn:not(.main):hover{background:var(--hover,rgba(0,0,0,.07))}

    .chip{border-radius:6px;height:24px;display:flex;align-items:center;gap:5px;padding:0 7px 0 8px;max-width:190px;background:var(--tint,#ea580c);color:#fff;border:0;font-size:12px;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,.25)}
    .chip.editing{--tint:#15803d}
    .chip:hover,.chip[aria-expanded=true]{filter:brightness(1.12)}
    .chip .id{font:600 11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;opacity:.86;overflow:hidden;text-overflow:ellipsis}
    .chip .car{font-size:11px;line-height:1}
    .chip .next{font-weight:700;background:rgba(255,255,255,.24);border-radius:3px;padding:0 4px;line-height:16px}
    .hint{border-radius:6px;padding:4px 9px;font-size:12px;white-space:nowrap;color:var(--fg2,#667)}

    .panel{width:min(296px,calc(100vw - 16px));border-radius:11px;display:flex;flex-direction:column;overflow:hidden}
    .panel:focus{outline:none}
    .held{position:fixed;pointer-events:none;background:rgba(59,130,246,.28);border-radius:2px}
    .panel header{display:flex;align-items:center;gap:8px;padding:8px 8px 4px 12px}
    .panel header b{flex:1;font-weight:600}
    .panel .x{width:24px;height:24px;border-radius:6px;display:grid;place-items:center}
    .panel .x:hover,.panel .path button:hover,.panel .reset:hover{background:var(--hover,rgba(0,0,0,.07))}
    .panel .path{display:flex;flex-wrap:wrap;align-items:center;padding:0 8px 8px;border-bottom:1px solid var(--line,rgba(0,0,0,.12));font:11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--fg2,#667)}
    .panel .path button{padding:1px 4px;border-radius:4px;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .panel .path button[aria-current]{color:var(--fg,#1f2328);font-weight:700}
    .panel .body{overflow:auto;padding:4px 12px 12px;overscroll-behavior:contain}
    .f{display:grid;grid-template-columns:72px minmax(0,1fr);align-items:center;gap:8px;min-height:34px;padding:3px 0}
    .f>.l{color:var(--fg2,#667)}
    .seg{display:flex;background:var(--hover,rgba(0,0,0,.06));border-radius:7px;padding:2px}
    .seg button{flex:1;height:24px;border-radius:5px;display:grid;place-items:center;font-size:12px;padding:0 3px;white-space:nowrap}
    .seg button[aria-pressed=true]{background:var(--bg,#fff);box-shadow:0 1px 2px rgba(0,0,0,.2);font-weight:600}
    .v{display:flex;align-items:center;gap:6px;min-width:0}
    .v .from{color:var(--fg2,#667);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .v .reset{width:24px;height:24px;border-radius:6px;display:grid;place-items:center;flex:none;margin-left:auto}
    .sw{width:22px;height:22px;border-radius:6px;border:1px solid rgba(128,128,128,.55);position:relative;overflow:hidden;flex:none;background-image:linear-gradient(45deg,#ccc 25%,transparent 25% 75%,#ccc 75%),linear-gradient(45deg,#ccc 25%,#fff 25% 75%,#ccc 75%);background-size:8px 8px;background-position:0 0,4px 4px}
    .sw i{position:absolute;inset:0}
    .sw input{position:absolute;inset:-4px;width:calc(100% + 8px);height:calc(100% + 8px);opacity:0;padding:0;border:0;cursor:pointer}
    .sw:focus-within{outline:2px solid var(--accent,#2563eb);outline-offset:1px}
    .pal{grid-column:2;display:flex;gap:5px;flex-wrap:wrap;padding-bottom:4px}
    .pal button{width:18px;height:18px;border-radius:50%;border:1px solid rgba(128,128,128,.55)}
    .pal button[aria-pressed=true]{outline:2px solid var(--accent,#2563eb);outline-offset:1px}
    .step{display:flex;align-items:center;gap:2px}
    .step button{width:26px;height:26px;border-radius:6px;background:var(--hover,rgba(0,0,0,.06))}
    .step input{width:64px;text-align:center}
    .note{color:var(--fg2,#667);font-size:11.5px;line-height:1.45;padding:4px 0 2px}
    .note.warn{color:var(--warn,#9a5b00)}
    .h{margin-top:6px;padding-top:6px;border-top:1px solid var(--line,rgba(0,0,0,.12))}
    details{margin-top:6px;border-top:1px solid var(--line,rgba(0,0,0,.12))}
    summary{cursor:pointer;padding:8px 0 4px;border-radius:4px}
    .acts{display:flex;align-items:center;gap:2px;padding:6px 8px;border-top:1px solid var(--line,rgba(0,0,0,.12))}
    .acts button{display:flex;align-items:center;justify-content:center;gap:5px;height:28px;min-width:28px;padding:0 6px;border-radius:6px;font-size:12px;color:var(--fg2,#667);white-space:nowrap}
    .acts button:not(:disabled):hover{background:var(--hover,rgba(0,0,0,.07));color:var(--fg,#1f2328)}
    .acts .remove{margin-left:auto}
    .acts .remove:not(:disabled){color:var(--err,#c62828)}
    .acts .remove:not(:disabled):hover{color:var(--err,#c62828)}
    .acts svg{width:14px;height:14px}
    label.ck{display:flex;align-items:center;gap:7px;min-height:28px;grid-column:2}
    label.ck input{width:15px;height:15px;accent-color:var(--accent,#2563eb)}
    @media (pointer:coarse){.bar button.m{width:44px;height:44px}.bar .ai,.chip{height:44px}.seg button,.step button,.v .reset,.panel .x,.acts button{min-width:36px;height:36px}.pal{gap:10px}.pal button{width:32px;height:32px}.sw{width:32px;height:32px}input,.btn{height:36px}.panel .path button{padding:7px 6px}}
  `

  const ui = h('div', { class: 'ui' })
  // Page listeners that wait for bubbling (slide keys, click-outside) must not see these.
  for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'keydown', 'keyup', 'keypress', 'input', 'change', 'wheel', 'touchstart', 'touchend', 'contextmenu', 'focusin', 'focusout']) {
    ui.addEventListener(type, (e) => e.stopPropagation())
  }
  // A click on a control that takes no typing leaves the focus and the selection alone.
  ui.addEventListener('mousedown', (e) => {
    if (!e.composedPath().some((n) => n.tagName === 'INPUT' || n.tagName === 'LABEL')) e.preventDefault()
  })

  // ---------- selection bar ----------
  const MARKS = [
    ['bold', 'B'],
    ['italic', 'I'],
    ['underline', 'U'],
    ['strike', 'X', true],
    ['code'],
    ['link', 'K'],
  ]
  let bar = null // { el, buttons, row, url }
  let barAt = null // the selection's rectangles, or null while there is nothing to show
  function buildBar() {
    const buttons = {}
    const row = h('div', { class: 'row', role: 'toolbar', 'aria-label': t('fmt.toolbar') })
    row.append(
      h('button', { class: 'ai', type: 'button', title: `${t('ai.edit')} (${combo('L')})`, onclick: () => rt.quote() }, icon(...ICONS.ai), t('ai.edit')),
      h('span', { class: 'sep', 'aria-hidden': 'true' }),
    )
    for (const [name, key, shift] of MARKS) {
      const label = t(`fmt.${name}`)
      buttons[name] = h(
        'button',
        { class: 'm', type: 'button', 'aria-label': label, title: key ? `${label} (${combo(key, shift)})` : label, onclick: () => (name === 'link' ? editLink() : rt.toggle(name)) },
        icon(...ICONS[name]),
      )
      row.append(buttons[name])
    }
    const why = h('span', { class: 'why', hidden: true })
    row.append(why)
    // one stop in the tab order; the arrows move inside
    row.addEventListener('keydown', (e) => {
      const all = [...row.querySelectorAll('button:not(:disabled)')]
      const at = all.indexOf(rt.focused())
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault()
        all[(at + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length]?.focus()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        rt.backToText()
      } else if (e.altKey && e.key === 'F10' && !chip.hidden) {
        e.preventDefault()
        chip.focus()
      }
    })
    const el = h('div', { class: 'pop bar', hidden: true }, row)
    ui.append(el)
    bar = { el, buttons, row, why, url: null }
  }

  // The link field takes the bar's place; the text selection waits.
  function editLink() {
    if (!rt.canFormat()) return rt.toggle('link')
    // all of this text is in one link: its address is changed on the link itself
    const outer = rt.outerLink()
    if (outer) return void openPanel(outer, { field: 'href' })
    const hold = rt.hold()
    if (!hold) return
    const { href } = rt.formatState()
    const input = h('input', { type: 'text', value: href ?? '', placeholder: 'https://', 'aria-label': t('fmt.linkUrl'), spellcheck: 'false', autocomplete: 'off' })
    const done = (value) => {
      closeLink()
      rt.release(hold, value === undefined ? null : () => rt.setLink(value))
    }
    const submit = () => {
      const value = input.value.trim()
      if (value === (href ?? '')) done()
      else if (value) done(value)
      else if (href != null) done(null)
      else done()
    }
    const box = h(
      'div',
      { class: 'url', role: 'group', 'aria-label': t('fmt.link') },
      input,
      h('button', { class: 'btn main', type: 'button', onclick: submit }, t('fmt.linkApply')),
      href != null ? h('button', { class: 'btn', type: 'button', onclick: () => done(null) }, t('fmt.linkRemove')) : null,
    )
    input.addEventListener('input', (e) => e.isTrusted && rt.linkTyped())
    box.addEventListener('keydown', (e) => {
      if (!e.isTrusted || e.isComposing) return
      if (e.key === 'Enter' && e.target === input) e.preventDefault(), submit()
      else if (e.key === 'Escape') e.preventDefault(), done()
    })
    bar.url = box
    bar.row.hidden = true
    bar.el.append(box)
    bar.el.hidden = false
    paint()
    input.focus()
    input.select()
  }
  function closeLink() {
    bar?.url?.remove()
    if (bar) (bar.url = null), (bar.row.hidden = false)
  }

  // ---------- the selected element's label ----------
  const chip = h('button', { class: 'pop chip', type: 'button', hidden: true, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => (panel ? closePanel() : openPanel()) })
  const hint = h('div', { class: 'pop hint', hidden: true })
  chip.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !e.isTrusted || panel) return
    e.preventDefault()
    rt.backToText()
  })
  ui.append(chip, hint)
  const typeName = (tag) => {
    const name = strings[`fmt.type.${tag}`]
    return name || (/^h[1-6]$/.test(tag) ? `${t('fmt.type.h')} ${tag[1]}` : '')
  }
  let chipKey = ''
  function fillChip(target) {
    const label = rt.label(target)
    const tag = target.tagName.toLowerCase()
    const next = rt.pendingMarks()
    const editing = rt.isEditing()
    const key = [label, editing, next.join(), Object.keys(strings).length].join('|')
    if (key === chipKey) return
    chipKey = key
    const name = typeName(tag)
    chip.classList.toggle('editing', editing)
    chip.title = `${label}\n${t('fmt.openProps')}`
    chip.setAttribute('aria-label', `${name || tag} ${label}. ${t('fmt.openProps')}`)
    chip.replaceChildren(
      ...(name ? [name] : []),
      h('span', { class: 'id' }, label),
      ...next.map((m) => h('span', { class: 'next' }, { bold: 'B', italic: 'I', underline: 'U', strike: 'S', code: '<>' }[m] ?? m)),
      h('span', { class: 'car', 'aria-hidden': 'true' }, '▾'),
    )
  }
  let hintLeft = 0
  function showHint() {
    if (!hintLeft) return
    hint.textContent = t('fmt.hint')
    hint.hidden = false
    setTimeout(hideHint, 6000)
  }
  function hideHint() {
    if (!hintLeft) return
    hintLeft = 0
    hint.hidden = true
    rt.post('hint-seen')
  }

  // ---------- properties panel ----------
  // { el, target, info, more, touched, typed, wide, write } while it is up. `typed`: the
  // fields the person typed in and has not left yet; `write`: the last change, to wait for.
  let panel = null
  let opening = 0
  async function openPanel(target = rt.selected(), { field = null } = {}) {
    if (!target) return
    hideHint()
    const seq = ++opening
    const fresh = !panel
    // An open text edit is written first, and goes on when the panel closes.
    const info = await rt.blockInfo(target, { suspend: fresh })
    if (seq !== opening) return
    if (field) rt.select(target)
    else target = rt.selected() || target
    if (!target.isConnected) return closePanel()
    if (fresh) {
      const el = h('div', { class: 'pop panel', role: 'dialog', 'aria-label': t('fmt.props'), tabindex: '-1' })
      el.addEventListener('keydown', (e) => {
        if (!e.isTrusted || e.isComposing || e.key !== 'Escape') return
        e.preventDefault()
        const field = e.target
        if (isDraft(field)) (field.value = field.dataset.was), left(field)
        else closePanel()
      })
      ui.append(el)
      panel = { el, target, info, more: false, wide: false, touched: new Set(), typed: new Set(), write: null }
      chip.setAttribute('aria-expanded', 'true')
    } else Object.assign(panel, { target, info })
    render()
    paint()
    const input = field && panel.el.querySelector(`[data-name="${field}"]`)
    if (input) input.focus(), input.select()
    else if (fresh) panel.el.focus({ preventScroll: true })
  }
  function closePanel({ resume = true } = {}) {
    opening++
    if (!panel) return
    const { el } = panel
    // leaving a field writes it: do that while the panel still knows its element
    if (el.contains(rt.focused())) rt.focused().blur()
    if (panel.typed.size) rt.fieldTyped(false)
    panel = null
    el.remove()
    chip.setAttribute('aria-expanded', 'false')
    rt.setPreview(null)
    rt.panelClosed(resume)
    paint()
  }
  let dry = null // set while a field only says what it would write
  function change(changes, { loc = panel?.info?.loc, touched = [] } = {}) {
    if (!panel || loc == null) return
    if (dry) return void (dry.draft = { loc, changes })
    flushField() // a click on a control leaves the focus where it was: write that field first
    for (const name of touched) panel.touched.add(name)
    panel.write = write(panel, loc, changes)
  }
  async function write(mine, loc, changes) {
    const info = await rt.editBlock(loc, changes)
    if (panel !== mine) return
    if (info) mine.info = info.loc === mine.info.loc ? info : (await rt.blockInfo(rt.selected() || mine.target)) || mine.info
    if (panel !== mine) return
    mine.target = rt.selected() || mine.target
    render()
    paint()
  }

  const isDraft = (f) => f?.dataset?.was != null && f.value !== f.dataset.was
  const flushField = () => {
    const f = rt.focused()
    if (panel?.el.contains(f) && isDraft(f)) f.blur()
  }
  // Only what the person typed is written: a page script can set a field's value and
  // move the focus too. While a field holds an unwritten draft the editor knows of it.
  function typing(input, commit) {
    const { name } = input.dataset
    input.addEventListener('input', (e) => {
      if (!e.isTrusted || !panel) return
      const first = !panel.typed.size
      panel.typed.add(name)
      // what an input method is still composing is not said yet
      if (!e.isComposing) rt.fieldTyped(true, wouldWrite(input, commit))
      else if (first) rt.fieldTyped(true)
    })
    // (Chrome does not mark this event as trusted; `typed` says the person typed here)
    input.addEventListener('compositionend', () => {
      if (panel?.typed.has(name)) rt.fieldTyped(true, wouldWrite(input, commit))
    })
    input.addEventListener('blur', () => commitField(input, commit))
  }
  // The editor can be closed with a field half typed: this is what it saves then.
  function wouldWrite(input, commit) {
    if (!isDraft(input)) return null
    dry = {}
    try {
      commit(input.value)
      return dry.draft ?? null
    } finally {
      dry = null
    }
  }
  function commitField(input, commit) {
    if (!isDraft(input) || !panel?.typed.has(input.dataset.name)) return
    input.dataset.was = input.value
    commit(input.value)
    left(input)
  }
  function left(input) {
    if (panel?.typed.delete(input.dataset.name) && !panel.typed.size) rt.fieldTyped(false)
  }
  const field = (label, ...kids) => h('div', { class: 'f' }, h('span', { class: 'l' }, label), ...kids)
  // `data-key`: a control's name across redraws, so the focus stays on it
  function segments(label, options, current, pick) {
    return h(
      'div',
      { class: 'seg', role: 'group', 'aria-label': label },
      ...options.map(([value, face, title]) =>
        h('button', { type: 'button', title: title ?? null, 'aria-label': title ?? null, 'aria-pressed': String(value === current), 'data-value': value ?? '', 'data-key': `${label}:${value ?? ''}`, onclick: () => value !== current && pick(value) }, face)),
    )
  }
  // A text field: written on Enter or when left, once, and only if it changed.
  function textField(label, name, value, write) {
    const input = h('input', { type: 'text', value: value ?? '', 'aria-label': label, 'data-name': name, 'data-was': value ?? '', spellcheck: 'false', autocomplete: 'off' })
    const commit = (typed) => write(typed.trim() === '' && name !== 'alt' ? null : typed)
    input.addEventListener('keydown', (e) => {
      if (e.isTrusted && e.key === 'Enter' && !e.isComposing) e.preventDefault(), commitField(input, commit)
    })
    typing(input, commit)
    return field(label, input)
  }

  const styleOf = () => getComputedStyle(panel.target)
  const fromCss = (value) => h('span', { class: 'from', title: value }, `${value} · ${t('fmt.pageCss')}`)
  const resetButton = (prop, also = {}) =>
    h('button', { class: 'reset', type: 'button', title: t('fmt.reset'), 'aria-label': `${t('fmt.reset')}: ${prop}`, 'data-key': `${prop}:reset`, onclick: () => change({ style: { [prop]: null, ...also } }) }, icon(...ICONS.reset))

  // Any CSS color as #rrggbb plus its opacity, through a canvas.
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const pen = canvas.getContext('2d', { willReadFrequently: true })
  function parseColor(css) {
    if (!css || !pen) return null
    pen.clearRect(0, 0, 1, 1)
    pen.fillStyle = '#010203'
    pen.fillStyle = css
    if (pen.fillStyle === '#010203' && !/^#010203$/i.test(css)) return null
    pen.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data
    return { hex: `#${[r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')}`, alpha: a / 255 }
  }
  // The colors this page uses, most used first.
  function palette() {
    const count = new Map()
    const add = (css, weight) => {
      const c = parseColor(css)
      if (c && c.alpha > 0.99) count.set(c.hex, (count.get(c.hex) || 0) + weight)
    }
    let n = 0
    for (const el of document.body.querySelectorAll('*')) {
      if (++n > 600) break
      const cs = getComputedStyle(el)
      if ([...el.childNodes].some((x) => x.nodeType === 3 && x.data.trim())) add(cs.color, 2)
      if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)') add(cs.backgroundColor, 3)
      if (parseFloat(cs.borderTopWidth) || parseFloat(cs.borderLeftWidth)) add(cs.borderLeftColor, 1)
    }
    return [...count].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([hex]) => hex)
  }
  function colorField(label, prop, colors) {
    const own = panel.info.style[prop]
    const css = styleOf().getPropertyValue(prop)
    const now = parseColor(css)
    const face = h('i')
    face.style.background = now?.alpha ? css : 'transparent'
    const input = h('input', { type: 'color', value: now?.hex ?? '#000000', 'aria-label': `${label}: ${t('fmt.custom')}`, 'data-key': `${prop}:custom` })
    // dragging in the picker only previews; letting go writes once
    input.addEventListener('input', () => {
      face.style.background = input.value
      rt.previewStyle(panel?.target, prop, input.value)
    })
    input.addEventListener('change', (e) => e.isTrusted && change({ style: { [prop]: input.value } }, { touched: [prop] }))
    return h(
      'div',
      { class: 'f' },
      h('span', { class: 'l' }, label),
      h('div', { class: 'v' }, h('span', { class: 'sw', title: t('fmt.custom') }, face, input), own != null ? h('span', { class: 'from', title: own }, own) : fromCss(now?.alpha ? now.hex : t('fmt.none')), own != null ? resetButton(prop) : null),
      h(
        'div',
        { class: 'pal', role: 'group', 'aria-label': `${label}: ${t('fmt.pageColors')}` },
        ...colors.map((hex) => {
          const dot = h('button', { type: 'button', title: hex, 'aria-label': hex, 'aria-pressed': String(!!now?.alpha && now.hex === hex), 'data-color': hex, 'data-key': `${prop}:${hex}`, onclick: () => change({ style: { [prop]: hex } }, { touched: [prop] }) })
          dot.style.background = hex
          return dot
        }),
      ),
    )
  }

  // A length: number, unit as written (px when there is none), - and +.
  // `more`: written along with it; `undo`: taken out along with it on reset.
  function sizeField(label, prop, { more = {}, undo = {} } = {}) {
    const own = panel.info.style[prop]
    const m = /^(-?[\d.]+)(px|em|rem|%|pt|vw)$/.exec(own ?? '')
    const px = Math.round(parseFloat(styleOf().getPropertyValue(prop)) * 10) / 10 || 0
    const unit = m?.[2] ?? 'px'
    const value = m ? Number(m[1]) : px
    const step = unit === 'em' || unit === 'rem' ? 0.1 : 1
    const write = (n) => {
      const v = Math.max(step, Math.round(n * 100) / 100)
      if (Number.isFinite(v)) void change({ style: { [prop]: `${v}${unit}`, ...more } }, { touched: [prop] })
    }
    const input = h('input', { type: 'text', inputmode: 'decimal', value: `${value}${unit}`, 'data-was': `${value}${unit}`, 'data-name': prop, 'aria-label': label })
    const commit = (text) => {
      const typed = /^\s*([\d.]+)\s*(px|em|rem|%|pt|vw)?\s*$/i.exec(text)
      if (!typed || !Number(typed[1])) return dry ? undefined : render()
      void change({ style: { [prop]: `${Number(typed[1])}${(typed[2] || unit).toLowerCase()}`, ...more } }, { touched: [prop] })
    }
    input.addEventListener('keydown', (e) => {
      if (!e.isTrusted || e.isComposing) return
      if (e.key === 'Enter') e.preventDefault(), commitField(input, commit)
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(), write(value + (e.key === 'ArrowUp' ? step : -step))
    })
    typing(input, commit)
    return field(
      label,
      h(
        'div',
        { class: 'v' },
        h(
          'span',
          { class: 'step' },
          h('button', { type: 'button', 'aria-label': `${label} −`, 'data-key': `${prop}:less`, onclick: () => write(value - step) }, '−'),
          input,
          h('button', { type: 'button', 'aria-label': `${label} +`, 'data-key': `${prop}:more`, onclick: () => write(value + step) }, '+'),
        ),
        // a value like clamp() or var(): shown as it is, since a number here replaces it
        own != null && !m ? h('span', { class: 'from', title: own }, own) : own == null ? h('span', { class: 'from' }, t('fmt.pageCss')) : null,
        own != null ? resetButton(prop, undo) : null,
      ),
    )
  }
  // An image's width. Where its height attribute sets the height, a new width alone would
  // stretch it: the height goes with it, and comes back on reset. A height written in its
  // style is the author's own and stays (with a field of its own).
  function imageSize(target, style) {
    const fixed = parseFloat(target.getAttribute('height')) > 0 && Math.abs(parseFloat(styleOf().height) - parseFloat(target.getAttribute('height'))) < 1
    const auto = style.height === 'auto'
    return [
      sizeField(t('fmt.width'), 'width', { more: style.height == null && fixed ? { height: 'auto' } : {}, undo: auto && target.hasAttribute('height') ? { height: null } : {} }),
      style.height != null && !auto ? sizeField(t('fmt.height'), 'height') : null,
    ].filter(Boolean)
  }

  function render() {
    const { el, target, info } = panel
    const at = el.querySelector('.body')?.scrollTop ?? 0
    // the focus stays where it is, and so does what is being typed: any write redraws
    const active = el.contains(rt.focused()) ? rt.focused() : null
    const { name: focus, key } = active?.dataset ?? {}
    const draft = focus && isDraft(active) ? active.value : null
    const caret = focus ? [active.selectionStart, active.selectionEnd] : null
    const colors = info?.editable ? palette() : []
    const parts = []
    const note = (key, warn) => h('div', { class: warn ? 'note warn' : 'note' }, t(key))

    if (!info) parts.push(note('fmt.generated'))
    else if (!info.editable) parts.push(note('fmt.noProps'))
    else {
      if (info.readOnly) parts.push(note('file.readOnly', true))
      else if (info.locked) parts.push(note('fmt.locked', true))
      const { tag, attrs, style } = info
      if (tag === 'img') {
        parts.push(
          textField(t('fmt.src'), 'src', attrs.src, (v) => change({ attrs: { src: v } })),
          textField(t('fmt.alt'), 'alt', attrs.alt, (v) => change({ attrs: { alt: v } })),
          ...imageSize(target, style),
        )
      }
      if (tag === 'a') {
        const blank = h('input', { type: 'checkbox', 'data-key': 'blank', onchange: (e) => change({ attrs: { target: e.target.checked ? '_blank' : null } }) })
        blank.checked = attrs.target === '_blank'
        parts.push(
          textField(t('fmt.linkUrl'), 'href', attrs.href, (v) => change({ attrs: { href: v } })),
          h('div', { class: 'f' }, h('label', { class: 'ck' }, blank, t('fmt.newTab'))),
        )
      }
      if (info.turnInto.length) {
        const tags = info.turnInto.includes(tag) ? info.turnInto : [tag, ...info.turnInto]
        parts.push(
          field(
            t('fmt.turn'),
            segments(t('fmt.turn'), tags.map((x) => [x, /^h\d$/.test(x) ? x.toUpperCase() : typeName(x) || x, /^h\d$/.test(x) ? typeName(x) : null]), tag, (to) => change({ tag: to }, { touched: ['tag'] })),
          ),
        )
        if (panel.touched.has('tag') && (attrs.class || attrs.id)) parts.push(note('fmt.classNote'))
      }
      if (info.list) {
        const seg = segments(t('fmt.list'), [['ul', t('fmt.ul')], ['ol', t('fmt.ol')]], info.list.tag, (to) => change({ tag: to }, { loc: info.list.loc }))
        seg.addEventListener('mouseenter', () => rt.setPreview(target.closest('ul,ol')))
        seg.addEventListener('mouseleave', () => rt.setPreview(null))
        parts.push(field(t('fmt.list'), seg))
        if (info.list.numbered && info.list.tag === 'ol') parts.push(note('fmt.numberNote'))
      }
      const inline = /^inline$/.test(styleOf().display)
      if (tag !== 'img') {
        if (!inline) {
          parts.push(
            field(
              t('fmt.align'),
              segments(
                t('fmt.align'),
                [[null, t('fmt.default'), t('fmt.pageCss')], ...['left', 'center', 'right'].map((v) => [v, icon(...ICONS[v]), t(`fmt.${v}`)])],
                style['text-align'],
                (v) => change({ style: { 'text-align': v } }, { touched: ['text-align'] }),
              ),
            ),
          )
        }
        parts.push(colorField(t('fmt.color'), 'color', colors), colorField(t('fmt.bg'), 'background-color', colors), sizeField(t('fmt.size'), 'font-size'))
      }
      if ([...panel.touched].some((p) => p !== 'tag' && style[p] != null && rt.overridden(target, p, style[p]))) parts.push(note('fmt.overridden', true))
      parts.push(note(tag === 'img' ? 'fmt.widthNote' : 'fmt.styleNote'))
      const more = h(
        'details',
        { open: panel.more },
        h('summary', { 'data-key': 'attrs' }, t('fmt.attrs')),
        ...['class', 'id', 'title'].map((name) => textField(name, name, attrs[name], (v) => change({ attrs: { [name]: v } }))),
      )
      more.addEventListener('toggle', () => {
        if (panel && more.isConnected) panel.more = more.open
        paint()
      })
      parts.push(more)
    }
    const body = h('div', { class: 'body' }, ...parts)
    if (info?.readOnly) for (const x of body.querySelectorAll('button,input')) x.disabled = true
    const swap = () =>
      el.replaceChildren(
        h('header', {}, h('b', {}, t('fmt.props')), h('button', { class: 'x', type: 'button', 'data-key': 'close', 'aria-label': t('close'), title: `${t('close')} (Esc)`, onclick: () => closePanel() }, icon(...ICONS.close))),
        crumbs(target),
        body,
        ...(info?.editable ? [actions(target, info)] : []),
      )
    swap()
    body.scrollTop = at
    if (!active) return
    const again = focus || key ? [...el.querySelectorAll('[data-name],[data-key]')].find((x) => (focus ? x.dataset.name === focus : x.dataset.key === key)) : null
    if (draft != null && again) again.value = draft
    // a control that is gone (the reset button after a reset): the panel keeps the focus
    ;(again && !again.disabled ? again : el).focus({ preventScroll: true })
    if (again && caret != null) again.setSelectionRange(...caret)
  }

  // What can be done with the element as a whole. The same by key on a selected element.
  function actions(target, { ops, readOnly }) {
    const button = (action, keys, text = false) => {
      const label = t(`fmt.${action}`)
      return h(
        'button',
        {
          class: action === 'remove' ? 'remove' : null,
          type: 'button',
          title: `${label} (${keys})`,
          'aria-label': `${label}: ${rt.label(target)}`,
          'data-key': `act:${action}`,
          disabled: readOnly || !ops[action],
          onclick: async () => {
            const mine = panel
            flushField()
            await mine.write
            if (panel === mine) void rt.act(mine.target, action)
          },
        },
        icon(...ICONS[action]),
        text ? label : null,
      )
    }
    const alt = MAC ? '⌥' : 'Alt+'
    return h('div', { class: 'acts', role: 'group', 'aria-label': t('fmt.element') }, button('up', `${alt}↑`), button('down', `${alt}↓`), button('copy', combo('D'), true), button('remove', MAC ? '⌫' : 'Delete', true))
  }

  // The way from the page down to what was clicked: every step is an element to edit.
  function crumbs(target) {
    const chain = rt.path()
    const shown = panel.wide ? chain : chain.slice(-4)
    if (!shown.includes(target)) shown.unshift(target)
    const hidden = chain.length - chain.filter((node) => shown.includes(node)).length
    return h(
      'nav',
      { class: 'path', 'aria-label': t('fmt.path') },
      ...(hidden
        ? [
            h('button', { type: 'button', 'data-key': 'path:more', title: t('fmt.pathMore'), 'aria-label': t('fmt.pathMore'), onclick: () => {
              panel.wide = true
              render()
              panel.el.querySelector('.path button')?.focus({ preventScroll: true })
              paint()
            } }, '…'),
            ' › ',
          ]
        : []),
      ...shown.flatMap((node, i) => {
        const b = h('button', { type: 'button', title: rt.label(node), 'data-key': `path:${chain.indexOf(node)}`, 'aria-current': node === target ? 'true' : null, onclick: () => void go(node) }, rt.label(node))
        b.addEventListener('mouseenter', () => rt.setPreview(node))
        b.addEventListener('mouseleave', () => rt.setPreview(null))
        return i ? [' › ', b] : [b]
      }),
    )
  }

  // To another element of the path. What is being typed belongs to this one: it is
  // written first (which can put a new element in its place).
  async function go(node) {
    const mine = panel
    const at = rt.path().indexOf(node)
    flushField()
    await mine.write
    if (panel !== mine) return
    const next = node.isConnected ? node : rt.path()[at]
    if (!next) return
    rt.setPreview(null)
    rt.select(next)
    void openPanel(next)
  }

  // The text a link is being typed for: the field has the focus, so the browser no
  // longer shows it as selected.
  const held = []
  function paintHeld() {
    const rects = bar?.url ? rt.heldRects() : []
    while (held.length > rects.length) held.pop().remove()
    rects.forEach((r, i) => {
      if (!held[i]) ui.prepend((held[i] = h('div', { class: 'held' })))
      Object.assign(held[i].style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` })
    })
  }

  // ---------- placing ----------
  const GAP = 8
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, Math.max(lo, hi)))
  const meets = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  const put = (el, left, top) => {
    el.style.left = `${Math.round(left)}px`
    el.style.top = `${Math.round(top)}px`
  }
  const boxAt = (left, top, el) => ({ left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight })

  function paint() {
    const target = rt.mode() === 'edit' ? rt.selected() : null
    if (panel && (!target || !target.isConnected)) return closePanel({ resume: false })
    paintHeld()

    // the bar goes above the first line selected, else under the last
    const show = rt.mode() === 'edit' && !panel && (bar?.url || barAt)
    if (show && !bar) buildBar()
    let barBox = null
    if (bar) {
      bar.el.hidden = !show
      const rects = rt.selectionRects() ?? barAt
      if (show && rects?.length) {
        barAt = rects
        const first = rects[0]
        const last = rects.at(-1)
        const w = bar.el.offsetWidth
        const tall = bar.el.offsetHeight
        const above = first.top - tall - GAP
        const below = last.bottom + GAP
        const top = above >= GAP ? above : below + tall <= innerHeight - GAP ? below : GAP
        const anchor = top === above ? first : last
        const left = clamp((anchor.left + anchor.right) / 2 - w / 2, GAP, innerWidth - w - GAP)
        put(bar.el, left, top)
        barBox = boxAt(left, top, bar.el)
      }
    }

    chip.hidden = !target
    if (target) {
      fillChip(target)
      const r = target.getBoundingClientRect()
      const seen = r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
      const w = chip.offsetWidth
      const tall = chip.offsetHeight
      const x = clamp(r.left, 2, innerWidth - w - 2)
      const right = clamp(r.right - w, 2, innerWidth - w - 2)
      const places = [
        [x, r.top - tall - 4],
        [right, r.top - tall - 4],
        [x, r.bottom + 4],
        [right, r.bottom + 4],
        [r.right + 4, r.top],
        // no room outside (a full-height section): in its corner, clear of the text
        [right, Math.max(2, r.top + 4)],
        [x, Math.max(2, r.top + 4)],
      ].filter(([a, b]) => a + w <= innerWidth - 2 && b >= 2 && b + tall <= innerHeight - 2)
      const free = places.filter(([a, b]) => !barBox || !meets(boxAt(a, b, chip), barBox))
      const best = panel && panel.chipAt && free.find(([a, b]) => a === panel.chipAt[0] && b === panel.chipAt[1])
        ? panel.chipAt
        : free.find(([a, b]) => !coversText(boxAt(a, b, chip))) ?? free[0]
      if (!seen || !best) chip.hidden = true
      else put(chip, best[0], best[1])
      if (panel && best) panel.chipAt = best
      if (!hint.hidden) {
        if (chip.hidden || show || panel) hint.style.visibility = 'hidden'
        else {
          hint.style.visibility = ''
          const cr = chip.getBoundingClientRect()
          const fits = cr.right + 6 + hint.offsetWidth <= innerWidth - 4
          put(hint, fits ? cr.right + 6 : clamp(cr.left, 4, innerWidth - hint.offsetWidth - 4), fits ? cr.top : cr.top > 34 ? cr.top - hint.offsetHeight - 4 : cr.bottom + 4)
        }
      }
    } else hint.style.visibility = 'hidden'

    if (panel) {
      const el = panel.el
      const low = innerHeight < 320 // docked at the bottom: there is no room beside the element
      const foot = innerHeight > 520 ? 52 : 8 // the editor's messages ("Edited … Undo") show there
      const room = low ? innerHeight - 16 : Math.min(460, innerHeight - 8 - foot)
      el.style.maxHeight = `${room}px`
      const c = chip.hidden ? target.getBoundingClientRect() : chip.getBoundingClientRect()
      const r = target.getBoundingClientRect()
      const w = el.offsetWidth
      const tall = el.offsetHeight
      const under = Math.max(c.bottom, r.bottom <= innerHeight * 0.55 ? r.bottom : c.bottom) + 6
      const over = Math.min(c.top, r.top) - tall - 6
      const top = low ? innerHeight - tall - 8 : under + tall <= innerHeight - foot ? under : over >= 8 ? over : clamp(under, 8, innerHeight - tall - foot)
      put(el, clamp(c.left, 8, innerWidth - w - 8), top)
    }
  }

  // Is there text of the page where the label would go?
  function coversText(box) {
    const old = ui.style.visibility
    ui.style.visibility = 'hidden' // the label itself must not be what is found
    try {
      for (const y of [box.top + 3, (box.top + box.bottom) / 2, box.bottom - 3]) {
        for (let x = box.left + 3; x < box.right; x += 20) {
          const at = rt.caretAt(x, y)
          if (at?.node?.nodeType !== 3 || !at.node.data.trim()) continue
          const range = document.createRange()
          range.setStart(at.node, Math.max(0, at.offset - 1))
          range.setEnd(at.node, Math.min(at.node.length, at.offset + 1))
          for (const r of range.getClientRects()) if (r.width && meets(box, r)) return true
        }
      }
      return false
    } finally {
      ui.style.visibility = old
    }
  }

  // ---------- from the runtime ----------
  // The selection changed or its marks did. `why`: null when it can be formatted.
  function showBar(rects, why = null) {
    if (!rects) {
      barAt = null
      if (bar && !bar.url) bar.el.hidden = true
      return
    }
    if (!bar) buildBar()
    hideHint()
    barAt = rects
    const s = rt.canFormat() ? rt.formatState() : null
    for (const [name] of MARKS) {
      const b = bar.buttons[name]
      b.hidden = !!why
      b.setAttribute('aria-pressed', s ? { on: 'true', off: 'false', mixed: 'mixed' }[s[name]] : 'false')
    }
    bar.row.querySelector('.sep').hidden = false
    bar.why.hidden = !why
    bar.why.textContent = why ? t(why) : ''
  }

  function setUi(m) {
    strings = m.strings || {}
    for (const [k, v] of Object.entries(m.theme || {})) if (/^\w+$/.test(k) && typeof v === 'string') ui.style.setProperty(`--${k}`, v)
    hintLeft = m.hint ? 1 : 0
    chipKey = ''
    if (bar && !bar.url) {
      bar.el.remove()
      bar = null
    }
    if (panel) render()
    paint()
  }

  return {
    ui,
    CSS,
    paint,
    setUi,
    showBar,
    showHint,
    openPanel,
    closePanel,
    editLink,
    barShown: () => !!bar && !bar.el.hidden,
    focusedField: () => (rt.focused()?.tagName === 'INPUT' ? rt.focused().type : null),
    linkOpen: () => !!bar?.url,
    flush: () => (flushField(), panel?.write),
    closeLink,
    panelOpen: () => !!panel,
    refresh: () => panel && void openPanel(rt.selected()),
    focusFirst: () => (bar && !bar.el.hidden ? bar.row.querySelector('button') : chip.hidden ? null : chip)?.focus(),
  }
}
