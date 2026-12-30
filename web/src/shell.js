// The static page frame: title bar, tab strip, banner slot, editor area,
// outline rail, empty state and toast layer. Feature modules fill these in.
import { $, h, MOD } from './dom.js'
import { fileName } from './filename.js'
import { iconCode, iconFiles, iconOutline, iconPointer, iconSpark } from './icons.js'
import { t } from './i18n.js'
import { settingsButton } from './settings.js'

export function buildShell(ctx) {
  ctx.showName = (name) => $('#fname').replaceChildren(...fileName(h, name))
  document.body.append(
    h(
      'div',
      { id: 'shell' },
      h(
        'header',
        { id: 'bar' },
        h(
          'button',
          {
            class: 'ghost',
            id: 'btn-files',
            title: `${t('file.open')} (${MOD}P)`,
            'aria-haspopup': 'dialog',
            onclick: () => ctx.picker.open(),
          },
          iconFiles(),
          h('span', { id: 'fname' }, t('file.open')),
        ),
        h('span', { id: 'save', role: 'status', 'data-state': '' }, h('i', { 'aria-hidden': 'true' }), h('span', { id: 'save-text' })),
        h('div', { class: 'spacer' }),
        h('span', { id: 'selinfo', hidden: true }),
        h(
          'button',
          {
            class: 'ghost',
            id: 'btn-quote',
            title: `${t('ai.edit')} (${MOD}L)`,
            'aria-label': t('ai.edit'),
            onpointerdown: (e) => e.preventDefault(),
            onmousedown: (e) => e.preventDefault(),
            onclick: () => ctx.quote.open(),
          },
          iconSpark(),
          h('span', {}, t('ai.edit')),
        ),
        h(
          'button',
          {
            class: 'ghost icon',
            id: 'btn-mode',
            title: t('mode.toInteract'),
            'aria-label': t('mode.interacting'),
            'aria-pressed': 'false',
            onclick: () => ctx.editor.setMode(document.querySelector('#btn-mode').getAttribute('aria-pressed') === 'true' ? 'edit' : 'interact'),
          },
          iconPointer(),
        ),
        h(
          'button',
          {
            class: 'ghost icon',
            id: 'btn-outline',
            title: t('outline'),
            'aria-label': t('outline'),
            'aria-pressed': 'false',
            'aria-controls': 'outline',
            onclick: () => ctx.outline.toggle(),
          },
          iconOutline(),
        ),
        h(
          'button',
          {
            class: 'ghost icon',
            id: 'btn-source',
            title: t('source.view'),
            'aria-label': t('source.view'),
            'aria-pressed': 'false',
            onclick: () => ctx.source.toggle(),
          },
          iconCode(),
        ),
        settingsButton(),
      ),
      h('nav', { id: 'tabs', 'aria-label': t('tabs.aria'), hidden: true }),
      h(
        'div',
        { id: 'modebar', hidden: true },
        h('span', {}, t('mode.interacting')),
        h('button', { type: 'button', class: 'ghost', onclick: () => ctx.editor.setMode('edit') }, t('mode.back'), h('kbd', {}, MOD === '⌘' ? '⌘E' : 'Ctrl+E')),
      ),
      h('div', { id: 'banner', hidden: true }),
      h(
        'div',
        { id: 'body' },
        h('nav', { id: 'outline', 'aria-label': t('outline.aria'), hidden: true }),
        h('div', { id: 'outline-shade', hidden: true, onclick: () => ctx.outline.dismiss() }),
        h('main', { id: 'scroller' }, h('div', { id: 'editor' }), h('div', { id: 'source', hidden: true })),
      ),
      h('div', { id: 'empty', hidden: true }),
    ),
    h('div', { id: 'toasts', role: 'status' }),
  )
  return { $, root: $('#shell') }
}
