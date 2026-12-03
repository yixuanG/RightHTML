// Interface strings in Chinese and English. t('key') picks the viewer's language
// (the setting, else the browser's); t('key', { name }) fills {name}.
// Add a string: give it a key in both tables. A key missing from `en` falls
// back to Chinese, so a gap shows up as untranslated text, never as a blank.
import { prefs } from './prefs.js'

const zh = {
  close: '关闭',
  unsaved: '未保存',
  'file.open': '打开文件',
  'ai.edit': 'AI 编辑',
  outline: '大纲',
  'outline.aria': '文档大纲',
  'outline.none': '没有标题',
  'source.view': '查看源码',
  'tabs.aria': '已打开的文件',
  'tabs.close': '关闭 {name}',

  'auth.page': '编辑器的授权已失效（服务可能重启过）。请从对话应用里重新打开编辑器。',
  'auth.short': '未授权：请重新打开编辑器',

  'banner.diff': '查看差异',
  'banner.takeDisk': '用磁盘版本',
  'banner.keepMine': '保留我的',
  'banner.diffTitle': '差异（− 磁盘　+ 我的）',
  'conflict.external': '磁盘上的文件被改过（可能是 AI 改的），而你还有没保存的修改。',
  'conflict.unsaved': '磁盘上的文件被改过，而你还有没保存的修改。',
  'file.removed': '文件已被删除或移走。',
  'file.notUtf8': '这个文件不是 UTF-8 编码，在这里只能看，不能改（保存会损坏原有内容）。',
  'file.resave': '重新保存',

  'status.unauthorized': '未授权',
  'status.reconnecting': '连接已断开，正在重连…',
  'status.delivered': '已发到对话',
  'status.wholeFile': '保存时会重写全文',
  'status.saving': '正在保存…',
  'status.saved': '已保存',
  'status.conflict': '有冲突',
  'status.saveFailed': '保存失败',

  'toast.synced': '已载入磁盘上的新改动',
  'toast.openFailed': '无法打开：{msg}',
  'toast.resolveFirst': '请先解决当前文件的保存问题。',
  'toast.saveFailed': '保存失败：{msg}',
  'save.blockedMissing': '没有保存：磁盘上的文件已被删除或移走。',
  'save.blockedChanged': '没有保存：你编辑期间，磁盘上的文件被改过。',

  'locate.noLine': '文件里没有这一行',
  'locate.noText': '这一行没有可定位的内容',
  'locate.notFound': '找不到这段文字，试试按行号定位',

  'empty.title': 'Markdown 编辑器',
  'empty.recent': '最近打开',
  'empty.project': '项目文件',
  'empty.hint': '想新建文件，在「打开文件」里输入路径即可。',

  'editor.placeholder': '输入 / 调出命令，或直接开始写…',
  'mermaid.previewLabel': '图表预览',
  'mermaid.editSource': '编辑源码',
  'mermaid.previewOnly': '只看图表',
  'mermaid.drawing': '正在绘制图表…',
  'mermaid.empty': '输入 Mermaid 源码后显示图表',
  'mermaid.alt': 'Mermaid 图表',
  'mermaid.error': '图表无法预览，请检查 Mermaid 源码。',
  'code.copy': '复制',
  'code.searchLanguage': '搜索语言',
  'code.noLanguage': '没有匹配的语言',

  'picker.placeholder': '搜索文件，或输入路径新建',
  'picker.aria': '搜索文件',
  'picker.loading': '正在读取项目文件…',
  'picker.openError': '打不开这个文件。请确认当前文件已保存，路径也没写错。',
  'picker.createFailed': '新建失败。{msg}',
  'picker.create': '新建 {name}',
  'picker.noMatch': '没有匹配的文件',
  'picker.typeToCreate': '输入文件名（如 notes.md）即可新建。',
  'picker.readError': '读取文件列表失败。{msg}',

  'quote.selectFirst': '先选中一段文字',
  'quote.inputAria': '给 AI 的修改要求',
  'quote.placeholder': '这段要怎么改？',
  'quote.add': '加入对话',
  'quote.send': '直接发送',
  'quote.closeAria': '关闭 AI 编辑',
  'quote.newline': '⇧↵ 换行',
  'quote.needInstruction': '直接发送需要写一句修改要求；也可以只把选区加入对话。',
  'quote.stale': '原文已经变了，请重新选择。',
  'quote.resolveFirst': '请先解决当前文件的保存问题。',
  'quote.queued': '已发到对话',
  'quote.failed': '没能发出。{msg}',
  'quote.full': '已有 50 条选区在等对话框接收，先发送或清掉一些。',
  'quote.copied': '引用已复制，粘贴到对话里即可',
  'quote.copy': '复制引用',
  'quote.copyManual': '没能写入剪贴板，请手动复制上面这一行。',
  'quote.copyFallbackHint': '没有连上对话，引用会复制到剪贴板，由你粘贴。',
  'quote.chipLabel': '文字选区',
  'quote.locate': '定位',

  settings: '设置',
  'settings.theme': '外观',
  'settings.scheme': '配色',
  'settings.size': '文字大小',
  'settings.small': '小',
  'settings.medium': '中',
  'settings.large': '大',
  'settings.width': '页面宽度',
  'settings.standard': '标准',
  'settings.wide': '宽',
  'settings.full': '撑满',
  'settings.language': '语言',
  'settings.system': '跟随系统',
  'settings.light': '浅色',
  'settings.dark': '深色',
  'settings.auto': '自动',
  'settings.neutral': '中性',
}

const en = {
  close: 'Close',
  unsaved: 'Unsaved',
  'file.open': 'Open file',
  'ai.edit': 'AI edit',
  outline: 'Outline',
  'outline.aria': 'Document outline',
  'outline.none': 'No headings',
  'source.view': 'View source',
  'tabs.aria': 'Open files',
  'tabs.close': 'Close {name}',

  'auth.page': 'This editor is no longer authorized (the server may have restarted). Reopen it from your chat app.',
  'auth.short': 'Not authorized. Reopen the editor.',

  'banner.diff': 'Show diff',
  'banner.takeDisk': 'Use disk version',
  'banner.keepMine': 'Keep mine',
  'banner.diffTitle': 'Diff (− disk   + mine)',
  'conflict.external': 'The file changed on disk (maybe the AI edited it), and you have unsaved changes.',
  'conflict.unsaved': 'The file changed on disk, and you have unsaved changes.',
  'file.removed': 'The file was deleted or moved.',
  'file.notUtf8': 'This file is not UTF-8. It is shown read-only here, because saving would damage it.',
  'file.resave': 'Save again',

  'status.unauthorized': 'Not authorized',
  'status.reconnecting': 'Reconnecting…',
  'status.delivered': 'Sent to chat',
  'status.wholeFile': 'Saving rewrites the whole file',
  'status.saving': 'Saving…',
  'status.saved': 'Saved',
  'status.conflict': 'Conflict',
  'status.saveFailed': 'Save failed',

  'toast.synced': 'Loaded new changes from disk',
  'toast.openFailed': 'Couldn’t open: {msg}',
  'toast.resolveFirst': 'Fix the save problem in this file first.',
  'toast.saveFailed': 'Save failed: {msg}',
  'save.blockedMissing': 'Not saved: the file was deleted or moved.',
  'save.blockedChanged': 'Not saved: the file changed on disk while you were editing.',

  'locate.noLine': 'The file has no such line',
  'locate.noText': 'Nothing to show on that line',
  'locate.notFound': 'Couldn’t find that passage. Try a line number.',

  'empty.title': 'Markdown editor',
  'empty.recent': 'Recent',
  'empty.project': 'Project files',
  'empty.hint': 'To create a file, type its path in Open file.',

  'editor.placeholder': 'Type / for commands, or just start writing…',
  'mermaid.previewLabel': 'Diagram preview',
  'mermaid.editSource': 'Edit source',
  'mermaid.previewOnly': 'Diagram only',
  'mermaid.drawing': 'Drawing diagram…',
  'mermaid.empty': 'Enter Mermaid source to see the diagram',
  'mermaid.alt': 'Mermaid diagram',
  'mermaid.error': 'Can’t preview this diagram. Check the Mermaid source.',
  'code.copy': 'Copy',
  'code.searchLanguage': 'Search languages',
  'code.noLanguage': 'No matching language',

  'picker.placeholder': 'Search files, or type a path to create one',
  'picker.aria': 'Search files',
  'picker.loading': 'Reading project files…',
  'picker.openError': 'Couldn’t open the file. Make sure this file is saved and the path is right.',
  'picker.createFailed': 'Couldn’t create the file. {msg}',
  'picker.create': 'Create {name}',
  'picker.noMatch': 'No matching files',
  'picker.typeToCreate': 'Type a name like notes.md to create a file.',
  'picker.readError': 'Couldn’t list files. {msg}',

  'quote.selectFirst': 'Select some text first',
  'quote.inputAria': 'Instruction for the AI',
  'quote.placeholder': 'What should change here?',
  'quote.add': 'Add to chat',
  'quote.send': 'Send now',
  'quote.closeAria': 'Close AI edit',
  'quote.newline': '⇧↵ new line',
  'quote.needInstruction': 'Send now needs an instruction. Or just add the selection to the chat.',
  'quote.stale': 'The text has changed. Select it again.',
  'quote.resolveFirst': 'Fix the save problem in this file first.',
  'quote.queued': 'Sent to chat',
  'quote.failed': 'Couldn’t send. {msg}',
  'quote.full': '50 selections are already waiting for the chat. Send or clear some first.',
  'quote.copied': 'Reference copied — paste it into the chat',
  'quote.copy': 'Copy reference',
  'quote.copyManual': 'Could not reach the clipboard. Copy the line above by hand.',
  'quote.copyFallbackHint': 'No chat connected. The reference will be copied for you to paste.',
  'quote.chipLabel': 'Selection',
  'quote.locate': 'Locate',

  settings: 'Settings',
  'settings.theme': 'Appearance',
  'settings.scheme': 'Color Scheme',
  'settings.size': 'Text Size',
  'settings.small': 'Small',
  'settings.medium': 'Medium',
  'settings.large': 'Large',
  'settings.width': 'Page Width',
  'settings.standard': 'Standard',
  'settings.wide': 'Wide',
  'settings.full': 'Full',
  'settings.language': 'Language',
  'settings.system': 'System',
  'settings.light': 'Light',
  'settings.dark': 'Dark',
  'settings.auto': 'Auto',
  'settings.neutral': 'Neutral',
}

export const strings = { zh, en }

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
