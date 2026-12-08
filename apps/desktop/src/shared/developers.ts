export type DevProvider = 'claude' | 'codex'
export interface DevUsage {
  input?: number
  output?: number
  cached?: number
  cost?: number
  windows?: { name: string; used?: number; resetsAt?: number }[]
  updatedAt?: number
  unavailable?: string
}
export interface DevelopersApi {
  devUsage(provider: DevProvider, profile?: string): Promise<DevUsage>
}
