import { withModelCallContext } from './model-call-metrics.js'
import { collectResult, type Engine, type EngineJobInput } from 'core'

export async function habitResult(engine: Engine, job: EngineJobInput): Promise<string> {
  try { return await withModelCallContext({ channel: 'background', purpose: 'habit-drafts' }, () => collectResult(engine, { ...job, effort: 'low' })) }
  catch (error) {
    if (job.signal?.aborted || !/stream disconnected before completion|stream closed before response\.completed/i.test(error instanceof Error ? error.message : '')) throw error
    return withModelCallContext({ channel: 'background', purpose: 'habit-drafts' }, () => collectResult(engine, { ...job, effort: 'low' }))
  }
}
