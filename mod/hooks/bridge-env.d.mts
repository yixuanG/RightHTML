import type { EngineInterface } from 'claude-code'

export function legacyBridgeEnvs(name: string): string[]
export function readLaunchEnv(engine: EngineInterface): Promise<{ server?: string; node?: string }>
