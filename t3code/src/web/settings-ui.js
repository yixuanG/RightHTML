// Native T3 Code Settings page (host.settings(Component)) using T3's built-in
// Section, Row, Switch, Select, Button, and Badge primitives.
// Passes controls via Row's `control` prop so they render inline right-aligned
// matching native T3 Code settings rows.

import { shortcuts } from '../../../web/src/shortcuts.js'

export const DEFAULT_PREFS = {
  theme: 'system', // 'system' | 'light' | 'dark'
  scheme: 't3', // 't3' | 'neutral' | 'claude' | 'codex'
  size: 'medium', // 'small' | 'medium' | 'large' (source editor font size)
  lang: 'system', // 'system' | 'zh' | 'en'
  autoFlash: true,
  slashCommands: true,
  chipBar: true,
}

export function createSettingsComponent(host, { getDiagnostics, transport, t }) {
  const { React, h } = host

  return function RightHtmlSettings({ ui }) {
    host.useLang()
    const prefs = { ...DEFAULT_PREFS, ...(host.storage.use('prefs', DEFAULT_PREFS) || {}) }
    const [serverState, setServerState] = React.useState({
      loading: true,
      ok: false,
      error: '',
      previewActive: false,
      previewPort: 0,
    })
    const diag = getDiagnostics()

    const checkServer = React.useCallback(() => {
      setServerState({ loading: true, ok: false, error: '', previewActive: false, previewPort: 0 })
      transport
        .ping()
        .then((res) =>
          setServerState({
            loading: false,
            ok: !!res?.ok,
            error: '',
            previewActive: !!res?.previewActive,
            previewPort: Number(res?.previewPort) || 0,
          }),
        )
        .catch((err) =>
          setServerState({
            loading: false,
            ok: false,
            error: err?.message || String(err),
            previewActive: false,
            previewPort: 0,
          }),
        )
    }, [])

    React.useEffect(() => {
      checkServer()
    }, [checkServer])

    const patch = (next) => {
      void host.storage.set('prefs', { ...prefs, ...next })
    }

    const selectRow = (title, value, options, onChange) => {
      const currentLabel = options.find(([v]) => v === value)?.[1] ?? value
      return h(ui.Row, {
        title,
        control: h(
          ui.Select,
          { value, onValueChange: onChange },
          h(ui.SelectTrigger, { className: 'w-36' }, h(ui.SelectValue, null, currentLabel)),
          h(
            ui.SelectPopup,
            null,
            options.map(([v, label]) => h(ui.SelectItem, { key: v, value: v }, label)),
          ),
        ),
      })
    }

    const storesOk = diag.hasDraftStore && diag.hasRightPanelStore

    return h(
      'div',
      { className: 'space-y-4' },
      h(
        ui.Section,
        { title: t('t3.settings.appearance'), description: t('t3.settings.desc') },
        selectRow(
          t('settings.theme'),
          prefs.theme,
          [
            ['system', t('settings.system')],
            ['light', t('settings.light')],
            ['dark', t('settings.dark')],
          ],
          (v) => patch({ theme: v }),
        ),
        selectRow(
          t('settings.scheme'),
          prefs.scheme,
          [
            ['t3', t('t3.settings.schemeT3')],
            ['neutral', t('settings.neutral')],
            ['claude', 'Claude'],
            ['codex', 'Codex'],
          ],
          (v) => patch({ scheme: v }),
        ),
        selectRow(
          t('settings.size'),
          prefs.size,
          [
            ['small', t('settings.small')],
            ['medium', t('settings.medium')],
            ['large', t('settings.large')],
          ],
          (v) => patch({ size: v }),
        ),
        selectRow(
          t('settings.language'),
          prefs.lang,
          [
            ['system', t('settings.system')],
            ['zh', '中文'],
            ['en', 'English'],
          ],
          (v) => patch({ lang: v }),
        ),
      ),
      h(
        ui.Section,
        { title: t('t3.settings.behavior') },
        h(ui.Row, {
          title: t('t3.settings.autoFlash'),
          description: t('t3.settings.autoFlashDesc'),
          control: h(ui.Switch, { checked: prefs.autoFlash !== false, onCheckedChange: (v) => patch({ autoFlash: !!v }) }),
        }),
        h(ui.Row, {
          title: t('t3.settings.chipBar'),
          description: t('t3.settings.chipBarDesc'),
          control: h(ui.Switch, { checked: prefs.chipBar !== false, onCheckedChange: (v) => patch({ chipBar: !!v }) }),
        }),
        h(ui.Row, {
          title: t('t3.settings.slash'),
          description: t('t3.settings.slashDesc'),
          control: h(ui.Switch, { checked: prefs.slashCommands !== false, onCheckedChange: (v) => patch({ slashCommands: !!v }) }),
        }),
      ),
      h(
        ui.Section,
        { title: t('settings.shortcuts') },
        [...shortcuts(t), { keys: /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘⌥⇧H' : 'Ctrl+Alt+Shift+H', text: t('t3.settings.globalOpen') }].map(({ keys, text }) =>
          h(ui.Row, { key: text, title: text, control: h('kbd', { className: 'font-mono text-xs text-muted-foreground whitespace-nowrap' }, keys) }),
        ),
      ),
      h(
        ui.Section,
        { title: t('t3.settings.diag') },
        h(ui.Row, {
          title: serverState.loading
            ? '…'
            : serverState.ok
              ? t('t3.settings.serverOk')
              : t('t3.settings.serverErr', { msg: serverState.error }),
          description: serverState.ok
            ? serverState.previewActive
              ? t('t3.settings.previewActive', { port: serverState.previewPort })
              : t('t3.settings.previewIdle')
            : undefined,
          control: h(
            'div',
            { className: 'flex items-center gap-2' },
            ui.Badge
              ? h(ui.Badge, { variant: serverState.ok ? 'secondary' : 'destructive' }, serverState.ok ? 'OK' : 'OFF')
              : null,
            h(ui.Button, { size: 'sm', variant: 'outline', onClick: checkServer }, t('t3.settings.recheck')),
          ),
        }),
        h(ui.Row, {
          title: storesOk ? t('t3.settings.storesOk') : t('t3.settings.storesPartial'),
          control: ui.Badge ? h(ui.Badge, { variant: storesOk ? 'secondary' : 'outline' }, storesOk ? 'OK' : 'Fallback') : null,
        }),
        h(ui.Row, {
          title: t('t3.settings.cwd'),
          description: diag.cwd || t('t3.settings.noCwd'),
        }),
      ),
    )
  }
}
