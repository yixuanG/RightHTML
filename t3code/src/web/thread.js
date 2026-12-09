// Resolves the active T3 thread's identity, workspace cwd, draft target, and
// whether it runs on the local (primary) machine.

export function parseThreadKey(threadKey) {
  if (typeof threadKey !== 'string') return null
  const idx = threadKey.indexOf(':')
  if (idx <= 0 || idx >= threadKey.length - 1) return null
  const environmentId = threadKey.slice(0, idx)
  const threadId = threadKey.slice(idx + 1)
  return { environmentId, threadId }
}

export function makeThreadKey(ref) {
  if (!ref || typeof ref !== 'object' || !ref.environmentId || !ref.threadId) return null
  return `${ref.environmentId}:${ref.threadId}`
}

export function getThreadShell(host, ref) {
  if (!ref?.environmentId || !ref?.threadId) return null
  try {
    if (host?.t3?.atoms?.threads?.threadShellAtom && typeof host.t3.get === 'function') {
      return host.t3.get(host.t3.atoms.threads.threadShellAtom(ref)) ?? null
    }
  } catch {}
  return null
}

// Provider-created subagents render read-only in T3's right panel (no composer),
// and deleted threads cannot receive drafts. Side chats, normal threads, and
// non-provider subagents all mount a live composer.
export function isComposableSideThread(host, ref) {
  if (!ref?.environmentId || !ref?.threadId) return false
  const shell = getThreadShell(host, ref)
  if (!shell) return true
  if (shell.deletedAt != null) return false
  if (shell.lineage?.relationshipToParent === 'subagent' && shell.creationSource === 'provider') {
    return false
  }
  return true
}

export function getThreadTitle(host, ref) {
  const shell = getThreadShell(host, ref)
  return typeof shell?.title === 'string' ? shell.title.trim() : ''
}

export function resolveThreadContext(host, t3, chatState) {
  const threadKey = typeof chatState?.threadKey === 'string' ? chatState.threadKey : null
  const parsed = parseThreadKey(threadKey)
  const environmentId = chatState?.environmentId || parsed?.environmentId || null
  const threadId = parsed?.threadId || null
  const ref = environmentId && threadId ? { environmentId, threadId } : null

  // 1. Local vs remote environment check via presentationsAtom
  let isLocal = true
  let envLabel = ''
  try {
    const presentations = host.t3?.atoms?.environments?.presentationsAtom
      ? host.t3.get(host.t3.atoms.environments.presentationsAtom)
      : null
    if (presentations instanceof Map && environmentId) {
      const pres = presentations.get(environmentId)
      const tag = pres?.entry?.target?._tag
      if (tag) isLocal = tag === 'PrimaryConnectionTarget'
      envLabel = pres?.entry?.target?.label || ''
    }
  } catch {}

  // 2. Thread shell -> worktreePath + projectId + title
  const shell = getThreadShell(host, ref)

  // 3. Draft session fallback for brand-new (unsubmitted) threads
  let draftSession = null
  const draftId = typeof chatState?.draftId === 'string' && chatState.draftId ? chatState.draftId : null
  try {
    const ds = t3?.draftStore?.getState?.()
    if (ref && typeof ds?.getDraftSessionByRef === 'function') {
      draftSession = ds.getDraftSessionByRef(ref)
    } else if (draftId && typeof ds?.getDraftSession === 'function') {
      draftSession = ds.getDraftSession(draftId)
    } else if (threadKey && ds?.draftThreadsByThreadKey) {
      draftSession = ds.draftThreadsByThreadKey[threadKey] ?? null
    }
  } catch {}

  const projectId = chatState?.projectId || shell?.projectId || draftSession?.projectId || null
  const worktreePath = shell?.worktreePath || draftSession?.worktreePath || null

  // 4. Project workspaceRoot via projectsAtoms.projectAtom
  let workspaceRoot = null
  try {
    if (environmentId && projectId && t3?.projectsAtoms?.projectAtom && host.t3?.get) {
      const proj = host.t3.get(t3.projectsAtoms.projectAtom({ environmentId, projectId }))
      workspaceRoot = proj?.workspaceRoot || proj?.cwd || null
    }
  } catch {}

  const cwd = worktreePath || workspaceRoot || chatState?.fallbackCwd || null
  const draftTarget = ref || draftId || null
  const title = typeof shell?.title === 'string' ? shell.title.trim() : ''

  return {
    threadKey,
    environmentId,
    threadId,
    projectId,
    ref,
    draftTarget,
    cwd,
    workspaceRoot,
    worktreePath,
    isLocal,
    envLabel,
    title,
  }
}

export function resolveFileAbs(cwd, relativePath) {
  if (!relativePath) return ''
  if (relativePath.startsWith('/')) return relativePath
  if (!cwd) return relativePath
  const cleanCwd = cwd.replace(/\/+$/, '')
  const cleanRel = relativePath.replace(/^\.\//, '')
  return `${cleanCwd}/${cleanRel}`
}

export function toRelativePath(cwd, absPath) {
  if (!cwd || !absPath) return absPath || ''
  const prefix = cwd.replace(/\/+$/, '') + '/'
  return absPath.startsWith(prefix) ? absPath.slice(prefix.length) : absPath
}
