// Side-effect-free i18n helper for the T3 Code RightHTML extension.
// Shares base strings from web/src/strings.js and adds T3-specific strings.
import { strings as base } from '../../../web/src/strings.js'

const extraZh = {
  't3.previewMode': 'T3 源码',
  't3.editInRightHtml': '用 RightHTML 编辑',
  't3.openRightHtml': '在 RightHTML 中打开',
  't3.locateChange': '定位改动',
  't3.reloadPage': '重新加载页面',
  't3.awayDetail': '预览页面发生了跳转，出于安全考虑已卸下该页面。点击下方按钮重新加载当前 HTML 文件。',
  't3.remoteNotice': '当前会话运行在远程环境（{env}），RightHTML 本地编辑仅支持本机工作区，已保留 T3 原生视图。',
  't3.addedToComposer': '已加入输入框',
  't3.sentToThread': '已发送到对话',
  't3.sendNoComposer': '当前无法自动提交输入框，选区已保留在草稿中，请按回车发送。',
  't3.sendWithDraftConfirm': '输入框里已有未发送的草稿，直接发送会一并提交。已改为加入输入框。',
  't3.chipRemove': '移除',
  't3.chipLocate': '定位',
  't3.slashOpened': '已在 RightHTML 打开 {file}',
  't3.slashLocated': '已在 RightHTML 中定位',
  't3.slashUsage': '用法：/html <路径> · /html --new <路径> · /html-locate <原文或文件:行号>',
  't3.settings.title': 'RightHTML 编辑器',
  't3.settings.desc': '在 T3 Code 右侧面板直接预览并单击改字 HTML 页面，无需常驻 4527 网关，⌘L 直接以芯片形式加入对话。',
  't3.settings.appearance': '外观与源码',
  't3.settings.schemeT3': '跟随 T3',
  't3.settings.behavior': '交互行为',
  't3.settings.autoFlash': 'AI 修改后自动高亮改动元素',
  't3.settings.autoFlashDesc': '检测到磁盘更新或编辑工具完成后自动滚动并闪烁改动内容。',
  't3.settings.slash': '启用 /html 与 /html-locate 命令',
  't3.settings.slashDesc': '在输入框按回车时拦截 /html、/html --new 和 /html-locate。',
  't3.settings.chipBar': '在输入框上方显示选区卡片栏',
  't3.settings.chipBarDesc': '一比一还原 Claude Code 的 Ⓗ 网页选区芯片悬停预览、⌖ 定位与 ✕ 移除按钮。',
  't3.settings.diag': '运行状态',
  't3.settings.serverOk': '后台服务已连接（无需常驻 4527 网关）',
  't3.settings.serverErr': '后台服务未就绪：{msg}',
  't3.settings.previewIdle': '按需预览：空闲（打开 HTML 时自动启动，关闭后自动释放）',
  't3.settings.previewActive': '按需预览：运行中（127.0.0.1:{port}，仅只读本地预览）',
  't3.settings.recheck': '重新检测',
  't3.settings.storesOk': 'T3 输入框与右侧面板已接通',
  't3.settings.storesPartial': '部分 T3 内部接口未找到（已安全降级）',
  't3.settings.cwd': '当前工作区',
  't3.settings.noCwd': '打开本地会话后显示',
  't3.settings.shortcuts': '快捷键：单击文本直接改字 · ⌘L 选中发给 AI · ⌘E 编辑/交互模式 · ⌘P 切换/新建 · ⌘S 保存 · 全局 ⌘⌥⇧H 打开 HTML',
}

const extraEn = {
  't3.previewMode': 'T3 Source',
  't3.editInRightHtml': 'Edit in RightHTML',
  't3.openRightHtml': 'Open in RightHTML',
  't3.locateChange': 'Locate edit',
  't3.reloadPage': 'Reload file',
  't3.awayDetail': 'The preview navigated away and was unloaded for safety. Reload the open HTML file to continue editing.',
  't3.remoteNotice': 'This thread runs on a remote environment ({env}). RightHTML local editing is available on local workspaces; keeping T3 native view.',
  't3.addedToComposer': 'Added to composer',
  't3.sentToThread': 'Sent to chat',
  't3.sendNoComposer': 'Could not auto-submit composer; the selection is staged in your draft—press Enter to send.',
  't3.sendWithDraftConfirm': 'Composer already has an unsent draft; added as a chip so your draft is not sent unexpectedly.',
  't3.chipRemove': 'Remove',
  't3.chipLocate': 'Locate',
  't3.slashOpened': 'Opened {file} in RightHTML',
  't3.slashLocated': 'Located in RightHTML',
  't3.slashUsage': 'Usage: /html <path> · /html --new <path> · /html-locate <text or file:lines>',
  't3.settings.title': 'RightHTML Editor',
  't3.settings.desc': 'WYSIWYG HTML editor docked in T3 Code’s right panel. No always-on port 4527 gateway; click text to edit directly and press ⌘L to stage selections as native composer chips.',
  't3.settings.appearance': 'Appearance & Source',
  't3.settings.schemeT3': 'Match T3',
  't3.settings.behavior': 'Behavior',
  't3.settings.autoFlash': 'Auto-flash AI edits',
  't3.settings.autoFlashDesc': 'Automatically highlight changed elements when disk updates or file_change items arrive.',
  't3.settings.slash': 'Enable /html and /html-locate commands',
  't3.settings.slashDesc': 'Intercept /html, /html --new, and /html-locate in the chat composer on Enter.',
  't3.settings.chipBar': 'Show selection chip bar above composer',
  't3.settings.chipBarDesc': 'Matches RightHTML in Claude Code with Ⓗ chip hover preview, ⌖ Locate, and ✕ Remove actions.',
  't3.settings.diag': 'Status',
  't3.settings.serverOk': 'Background service connected (no always-on port 4527 gateway)',
  't3.settings.serverErr': 'Background service unavailable: {msg}',
  't3.settings.previewIdle': 'On-demand preview: idle (starts when an HTML file opens, closes automatically after)',
  't3.settings.previewActive': 'On-demand preview: active (127.0.0.1:{port}, read-only ephemeral)',
  't3.settings.recheck': 'Recheck',
  't3.settings.storesOk': 'T3 composer & right panel connected',
  't3.settings.storesPartial': 'Some T3 internals unavailable (graceful fallback active)',
  't3.settings.cwd': 'Active workspace',
  't3.settings.noCwd': 'Open a local thread to see workspace',
  't3.settings.shortcuts': 'Shortcuts: Click text to edit · ⌘L Quote to AI · ⌘E Edit/Interact · ⌘P Quick open/create · ⌘S Save · Global ⌘⌥⇧H Open HTML',
}

export const allStrings = {
  zh: { ...base.zh, ...extraZh },
  en: { ...base.en, ...extraEn },
}

export function createTranslator(getLang) {
  return function t(key, vars) {
    const lang = getLang() === 'zh' ? 'zh' : 'en'
    const s = allStrings[lang][key] ?? allStrings.zh[key] ?? key
    return vars ? s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? '')) : s
  }
}
