// One mutable object holds everything the editor is currently doing. Modules
// import it directly; anything that spans features is wired in app.js.
export const app = {
  text: null, // the open file's source as edited here
  previewUrl: null,
  previewRoot: '', // what "/" means in the preview: root-relative URLs are rebased onto it
  pageAway: false, // the preview shows another page than the open file (a followed link)
  pageStale: false, // the preview shows another revision of the file than app.text: editing waits
  scripted: false, // app.text runs scripts of its own (html-core hasScripts, read here, not from the page)
  noScripts: false, // the preview was served with the page's scripts blocked
  mode: 'edit', // 'edit' or 'interact'
  selected: null, // what the page reports as selected
  selectedInfo: null,
  path: null,
  rel: null,
  name: null,
  baseHash: null,
  savedText: '',
  dirty: false,
  saving: false,
  saveTimer: null,
  readOnly: null, // why the open file cannot be edited here ('encoding'), or null
  pendingDisk: null, // {content, hash} from an external change while dirty, or a 409
  loading: false,
  tabs: [],
}

// Open files stay as tabs across reloads. Invalid entries are dropped quietly.
app.tabs = (() => {
  try {
    const t = JSON.parse(localStorage.getItem('mir-tabs') || '[]')
    return Array.isArray(t) ? t.filter((x) => x && typeof x.path === 'string').slice(0, 30) : []
  } catch {
    return []
  }
})()

export function storeTabs() {
  try {
    localStorage.setItem('mir-tabs', JSON.stringify(app.tabs))
  } catch {}
}
