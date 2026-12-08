// Interface strings in Chinese and English. t('key') picks the viewer's language
// (the setting, else the browser's); t('key', { name }) fills {name}.
import { prefs } from './prefs.js'
import { strings, zh } from './strings.js'

export { strings }

export const lang =
  prefs.lang === 'zh' || prefs.lang === 'en'
    ? prefs.lang
    : /^zh\b/i.test(navigator.language || '')
      ? 'zh'
      : 'en'

document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'

export function t(key, vars) {
  const s = strings[lang][key] ?? zh[key] ?? key
  return vars ? s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? '')) : s
}

// CSS-drawn labels (the editor toolbar's AI button) read their text from here.
document.documentElement.style.setProperty('--mir-ai-label', JSON.stringify(t('ai.edit')))
