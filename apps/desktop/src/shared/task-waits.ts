import { answerText } from './answer-text.js'

export type WorkState = 'running' | 'waiting' | 'failed' | 'partial' | 'done'

interface WaitingPart { state: string; parentId?: string | null; askedBy?: string | undefined }
export const waitingParts = <T extends WaitingPart>(parts: readonly T[]): T[] => parts.filter(part => part.state === 'waiting' && (part.parentId === undefined || part.parentId === null || !!part.askedBy))

export function workState(parts: readonly WaitingPart[]): WorkState {
  const states = parts.map(part => part.state)
  return waitingParts(parts).length ? 'waiting'
    : states.some(state => state === 'running' || state === 'working') ? 'running'
      : states.some(state => state === 'failed') ? 'failed'
        : states.some(state => state === 'partial') ? 'partial' : 'done'
}

interface WaitingTask { state: string; question?: string | undefined; approvals: readonly { answer?: unknown }[]; awaitingEmployees?: boolean | undefined }
export const awaitingEmployees = (task: WaitingTask): boolean =>
  task.state === 'waiting' && !task.question && !task.approvals.some(approval => !approval.answer) && task.awaitingEmployees === true

interface Part { parentId: string | null; askedBy?: string | undefined; state: string; result?: string | undefined }
interface PartTask { state: string; team?: { members: readonly Part[] } | undefined }
const waitingPart = (task: PartTask): Part | undefined =>
  task.state === 'running' || task.state === 'waiting' ? waitingParts(task.team?.members ?? [])[0] : undefined

export const gateTask = <T extends { botId: string }>(tasks: readonly T[], room: string): T | undefined => tasks.filter(task => task.botId === room).at(-1)

interface AskTask extends PartTask { id: string; state: string; question?: string | undefined; approvals: readonly { answer?: unknown }[]; log: readonly { at: string }[] }
interface SaidTurn { role: string; aside?: boolean | undefined; at?: string | undefined }

export const heldQuestion = (task: AskTask): boolean => !!task.question && (task.state === 'waiting' || (task.state === 'running' && task.approvals.some(approval => !approval.answer)))

export const askKey = (task: AskTask): string | undefined => heldQuestion(task) ? `${task.id}\n${task.log.at(-1)?.at ?? ''}` : undefined

export const repliedTo = (task: AskTask, turns: readonly SaidTurn[]): boolean => {
  const at = task.log.at(-1)?.at
  return heldQuestion(task) && at !== undefined && turns.some(turn => turn.role === 'user' && !turn.aside && !!turn.at && turn.at > at)
}

export interface AskFacts { asking: boolean; task: AskTask | null | undefined; replied: boolean; settled: string | undefined; failed: boolean; gate: boolean }

export interface RoomAsk { choice: boolean; question: boolean; approvals: boolean; part: string | undefined; gate: boolean; questionShown: string | undefined }

export function roomAsk({ asking, task, replied, settled, failed, gate }: AskFacts): RoomAsk {
  const approvals = !!task && !task.question && task.approvals.some(approval => !approval.answer) && (task.state === 'running' || task.state === 'waiting' || (task.state === 'failed' && !failed && settled === undefined))
  const choice = asking && !approvals && !gate
  const held = !!task && heldQuestion(task)
  const bubble = !!task?.question && answerText(task.question).trim() === answerText(settled ?? '').trim()
  const question = held && !replied && !choice && !bubble
  const part = task && !task.question && !approvals && !choice ? waitingPart(task) : undefined
  return { choice, question, approvals, part: part && (part.result ?? ''), gate, questionShown: held && !question ? task.question : settled }
}

export const asksPerson = (ask: RoomAsk): boolean => ask.choice || ask.question || ask.approvals || ask.part !== undefined || ask.gate
