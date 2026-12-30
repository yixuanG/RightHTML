// Undo and redo for finished visual edits, shared by the web editor and the T3 Code
// panel. An entry is one edit: { before, after, loc, tag, ... }, the whole text on both
// sides of it. An edit can be taken back only while the text is still what it left.
// The oldest go first: past `keep` edits, or `room` characters of text in all.
export function createEditHistory(keep = 50, room = 40_000_000) {
  let done = []
  let undone = []
  return {
    push(entry) {
      done.push(entry)
      const size = () => done.reduce((n, e) => n + e.after.length, 0)
      while (done.length > keep || (done.length > 1 && size() > room)) done.shift()
      undone = []
    },
    clear() {
      done = []
      undone = []
    },
    canUndo: () => done.length > 0,
    canRedo: () => undone.length > 0,
    // The next edit to take back (or do again), moved to the other side; null when there
    // is none; 'changed' when the text is no longer the one it belongs to.
    step(redo, text) {
      const from = redo ? undone : done
      const entry = from.at(-1)
      if (!entry) return null
      if (text !== (redo ? entry.before : entry.after)) {
        // That side is lost; what was just taken back can still be done again.
        if (redo) undone = []
        else done = []
        return 'changed'
      }
      from.pop()
      ;(redo ? done : undone).push(entry)
      return entry
    },
  }
}
