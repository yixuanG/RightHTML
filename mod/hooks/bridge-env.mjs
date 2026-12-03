// RightHTML has no earlier product names, so there are no fallback variables.
// The mod runtime requires literal names at its environment-read call sites so it
// can enumerate the accessed variables.
export const legacyBridgeEnvs = (_name) => []

export async function readLaunchEnv($) {
  const server = await $.env.get('RIGHTHTML_SERVER').catch(() => undefined)
  const node = await $.env.get('RIGHTHTML_NODE').catch(() => undefined)
  return { server, node }
}
