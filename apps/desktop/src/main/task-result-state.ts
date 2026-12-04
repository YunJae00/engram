import type { AgentLoopResult } from 'core'

export function canLearnTurn(result: Pick<AgentLoopResult, 'asked' | 'stopped' | 'pending' | 'incomplete'>): boolean {
  return !(result.asked || result.stopped || result.pending || result.incomplete)
}
