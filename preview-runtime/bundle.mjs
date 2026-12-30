// The runtime as the preview serves it: one script, its parts sharing one scope.
import fsp from 'node:fs/promises'

const PARTS = ['marks.js', 'format-ui.js', 'runtime.js']

export async function readRuntime(dir = new URL('./', import.meta.url)) {
  const code = await Promise.all(PARTS.map((name) => fsp.readFile(new URL(name, dir), 'utf8')))
  return `;(() => {\n${code.join('\n')}\n})()\n`
}
