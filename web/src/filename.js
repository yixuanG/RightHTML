// A file name that gives up its middle first: "landing-page-w….html" still says what
// kind of file it is. `h` builds an element (each editor has its own).
export function fileName(h, name) {
  const at = name.lastIndexOf('.')
  const tail = at > 0 && name.length - at < 8 ? Math.max(0, at - 2) : Math.max(0, name.length - 6)
  return [h('span', { class: 'fn-a' }, name.slice(0, tail)), h('span', { class: 'fn-b' }, name.slice(tail))]
}
