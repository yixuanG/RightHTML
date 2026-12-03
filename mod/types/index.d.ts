export type BridgeStatus = {
  up: boolean
  root: string
  current: string
  currentAbs: string
  pending: number
  parked?: number
  // the bridge is rooted outside this session's folder: another session owns the editor
  elsewhere?: boolean
  // the language the mod speaks: the editor's choice, else the session's locale
  lang?: 'en' | 'zh'
}

export type Delivered = {
  id: number
  source: string
  lines: string
  prompt: string
  mode: 'insert' | 'send' | 'attach'
  at: number
}

// A quote shown in the prompt box as `ref`, attached as `quote` when sent. A chip is
// known by its number `n` (the label's language does not matter); entries written
// before build v16 have no `n` and are read as the number their label carries.
export type Staged = {
  n?: number
  ref: string
  quote: string
  at: number
  // what the chip's card shows and its locate button points at
  source?: string
  lines?: string
  text?: string
}

declare module 'claude-code' {
  interface PluginState {
    'righthtml': { status: Shaped<BridgeStatus>; delivered: Shaped<Delivered[]>; staged: Shaped<Staged[]>; shown: Shaped<number[] | null>; carried: Shaped<boolean> }
    // read once at start, to take over chips staged under the earlier names
    'markitright': { staged: Shaped<Staged[]> }
    'edit-in-claude': { staged: Shaped<Staged[]> }
  }
}
