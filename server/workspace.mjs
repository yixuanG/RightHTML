import path from 'node:path'

// A session owns quotes and editor state for its working folder and descendants.
export function holdsRoot(sessionRoot, root) {
  const relative = path.relative(sessionRoot, root)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}
