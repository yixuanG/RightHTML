// The shortcuts, for the settings of both editors: [what the keys are, the string key].
const MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '')
const mod = (k) => (MAC ? `⌘${k}` : `Ctrl+${k}`)
const shift = (k) => (MAC ? `⇧${k}` : `Shift+${k}`)
const alt = (k) => (MAC ? `⌥${k}` : `Alt+${k}`)

export const shortcuts = (t) =>
  [
    [t('keys.clickKey'), 'keys.click'],
    ['↵', 'keys.enter'],
    [shift('↵'), 'keys.break'],
    ['Esc', 'keys.escape'],
    [['B', 'I', 'U', 'K'].map(mod).join(' '), 'keys.marks'],
    [alt('F10'), 'keys.focus'],
    [mod('L'), 'keys.quote'],
    [`${mod('Z')} ${MAC ? '⇧⌘Z' : 'Ctrl+Y'}`, 'keys.undo'],
    [MAC ? '⌫' : 'Delete', 'keys.remove'],
    [mod('D'), 'keys.copy'],
    [`${alt('↑')} ${alt('↓')}`, 'keys.move'],
    [mod('E'), 'keys.mode'],
    [mod('P'), 'keys.open'],
    [mod('S'), 'keys.save'],
  ].map(([keys, name]) => ({ keys, text: t(name) }))
