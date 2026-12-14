import { vi } from 'vitest'
import { listTasks, settleMember, updateTask, type DelegatedTask, type TeamMember } from 'core'
import type { TurnOutcome } from '../src/main/task-runner.js'
import { done, setup } from './task-runner-fixture.js'

type PartScript = { who: string; outcome: 'working' | 'done' | 'partial' | 'nothing'; after?: number; answer?: string; sources?: string[] }
type ModelScript = string | TurnOutcome | { startAfter?: number; silenceAfter?: number; result: string | TurnOutcome }
type JobScript = { parts?: PartScript[]; model?: ModelScript[]; transcriptFailure?: boolean; dueAfter?: number }

export async function scriptedJob(script: JobScript) {
  const model = [...(script.model ?? [])]
  const decisions: string[] = []
  let dueFinished = false
  const world = await setup(async (_request, turn) => {
    if (turn === 1 && script.parts?.length) {
      const task = (await listTasks(world.paths)).at(-1)!
      await updateTask(world.paths, task.id, current => {
        current.team = { members: script.parts!.map((part, index): TeamMember => ({ id: `part-${index + 1}`, parentId: null, depth: 1, role: part.who, brief: current.goal, botId: `mate-${index + 1}`, lookup: true, background: true, state: 'working', sessionKey: `script-${index + 1}`, hiredAt: new Date().toISOString() })), ask: current.goal, hires: script.parts!.length, maxHires: 6, maxDepth: 2, big: false }
      })
    }
    let answer = model.shift() ?? ''
    if (typeof answer === 'object' && 'result' in answer) {
      if (answer.startAfter) await new Promise(resolve => setTimeout(resolve, answer.startAfter))
      if (answer.silenceAfter) await new Promise(resolve => setTimeout(resolve, answer.silenceAfter))
      answer = answer.result
    }
    return typeof answer === 'string' ? done(answer) : answer
  }, undefined, undefined, undefined, undefined, () => !!script.transcriptFailure)
  const task = async (): Promise<DelegatedTask> => (await listTasks(world.paths))[0]!
  const recordDecision = async () => {
    const current = await task()
    if (current.question) decisions.push(current.question)
    return current
  }
  const end = async (index: number) => {
    const part = script.parts?.[index]
    if (!part || part.outcome === 'working') return
    await updateTask(world.paths, (await task()).id, current => {
      settleMember(current.team!.members[index]!, { answer: '', handBack: { items: part.outcome === 'nothing' ? [] : [{ text: part.answer ?? `${part.who}의 결과`, sources: part.sources ?? ['https://example.org/source'] }], status: part.outcome } }, new Date().toISOString())
    })
  }
  return {
    ...world,
    decisions,
    task,
    start: async (ask: string) => {
      await world.chat(ask)
      const current = await recordDecision()
      for (const [index, part] of (script.parts ?? []).entries()) if (part.after !== undefined) setTimeout(() => { void end(index) }, part.after)
      if (script.dueAfter !== undefined) setTimeout(() => { void world.runner.report(current.id, 'bot-bot-1').then(() => { dueFinished = true }) }, script.dueAfter)
    },
    reply: async (answer: string) => {
      await world.chat(answer)
      await recordDecision()
    },
    dueFinished: () => dueFinished,
    answers: () => world.delivered,
    advance: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    end,
  }
}
