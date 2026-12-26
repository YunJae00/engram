import { botChannel, workChannel } from './place.js'
export const DELETE_CARD = 'engram://delete-file/'
interface WaitingTask { state: string; question?: string | undefined; approvals: readonly { answer?: unknown }[]; awaitingEmployees?: boolean | undefined }
export const awaitingEmployees = (task: WaitingTask): boolean =>
  task.state === 'waiting' && !task.question && !task.approvals.some(approval => !approval.answer) && task.awaitingEmployees === true

type CardFate = 'approved' | 'declined' | 'expired' | 'closed'
export const cardFate = (task: { state: string }, card: { answer?: string | undefined; ended?: 'expired' | 'closed' | undefined }): CardFate | undefined =>
  card.ended ?? (card.answer === 'decline' ? 'declined' : card.answer ? 'approved' : ['done', 'failed', 'stopped'].includes(task.state) ? 'closed' : undefined)

interface CardTask { id: string; state: string; room?: string | undefined; botId: string; approvals: readonly { id: string; words: string; url: string; host: string; at: string; answer?: string | undefined; settled?: boolean | undefined; ended?: 'expired' | 'closed' | undefined }[] }
export const pillCards = (tasks: readonly CardTask[], room: string): { task: string; id: string; words: string; url: string; host: string }[] =>
  tasks.filter(task => workChannel(task) === botChannel(room))
    .flatMap(task => task.approvals.filter(card => !card.settled && !cardFate(task, card)).map(card => ({ at: card.at, mark: { task: task.id, id: card.id, words: card.words, url: card.url, host: card.host } })))
    .sort((a, b) => a.at.localeCompare(b.at))
    .map(card => card.mark)

export function cardView(task: { state: string; approvals: readonly { id: string; answer?: string | undefined; ended?: 'expired' | 'closed' | undefined }[] } | null | undefined, id: string, stored: CardFate | undefined): { fate: CardFate | undefined; live: boolean; open: number } {
  const live = task?.approvals.find(one => one.id === id)
  return { fate: stored ?? (task === null ? 'closed' : task && live ? cardFate(task, live) : undefined), live: !!live, open: task?.approvals.filter(one => !one.answer).length ?? 0 }
}

export interface DecisionTurn { id?: string; role: string; text: string; at?: string; options?: readonly string[]; error?: boolean; streaming?: boolean; progress?: boolean; sent?: unknown; card?: unknown }
export interface DecisionJob extends WaitingTask { id: string; botId: string; approvals: readonly { id: string; answer?: unknown }[]; team?: { members: readonly { state: string }[] } | undefined }
export interface RoomDecision { id: string; choice?: string; room: string; kind: 'approval' | 'choice' | 'question'; question: string; options: string[]; actionable: boolean; waitingPart?: true }
export interface RoomShown { failure: boolean; question: string }
export type ApprovalView = 'hidden' | 'status' | 'actions'
type DecisionRoom = { id: string; busy: boolean; friend?: boolean }

const CARD_OPTIONS = 4
const GATED = ['running', 'waiting', 'failed']
const NOTHING_SHOWN: RoomShown = { failure: false, question: '' }

const lastSaid = (room: DecisionRoom, transcript: readonly DecisionTurn[]): DecisionTurn | undefined => {
  const last = transcript.filter(turn => !turn.sent && !turn.card && !turn.progress).at(-1)
  return !room.busy && last?.role === 'assistant' && !last.streaming && !last.error ? last : undefined
}

export const roomShown = (room: DecisionRoom, transcript: readonly DecisionTurn[]): RoomShown => ({ failure: !!transcript.at(-1)?.error, question: lastSaid(room, transcript)?.text ?? '' })

export function approvalView(task: DecisionJob | null | undefined, shown: RoomShown & { repeats?: boolean } = NOTHING_SHOWN): ApprovalView {
  const pending = task?.approvals.some(one => !one.answer)
  if (!task || !GATED.includes(task.state) || task.state === 'failed' && (shown.failure || !!shown.question) || task.state === 'waiting' && !task.question && !pending && !!shown.question || !!task.question && shown.repeats || task.state === 'running' && !pending || awaitingEmployees(task)) return 'hidden'
  return pending && !task.question ? 'actions' : 'status'
}

export const visibleGates = (channel: string, waiting: readonly { type: string; channel?: string | undefined }[], permission: boolean): number =>
  Number(waiting.some(one => one.type === 'press:ask' && one.channel === channel)) + Number(waiting.filter(one => one.type === 'routine:submit').at(-1)?.channel === channel) + Number(permission)

export function roomDecision(room: DecisionRoom, transcript: readonly DecisionTurn[], jobs: readonly DecisionJob[], gates: number): RoomDecision | undefined {
  const job = jobs.filter(one => one.botId === room.id).at(-1)
  const shown = lastSaid(room, transcript)
  const pending = approvalView(job, roomShown(room, transcript)) === 'actions' ? job!.approvals.filter(one => !one.answer) : []
  const options = room.friend ? [] : (shown?.options ?? []).slice(0, CARD_OPTIONS)
  const choice = shown?.id && options.length ? `choice:${room.id}:${shown.id}` : undefined
  const base = { room: room.id, question: shown?.text ?? '', options, ...(choice ? { choice } : {}) }
  const part = job?.team?.members.some(member => member.state === 'waiting') ? { waitingPart: true as const } : {}
  if (pending.length || gates > 0) return { ...base, ...part, id: `approval:${job?.id ?? room.id}:${pending.map(one => one.id).join(',')}`, kind: 'approval', actionable: true }
  if (choice) return { ...base, ...part, id: choice, kind: 'choice', actionable: true }
  if (shown && job?.question) return { ...base, id: `question:${job.id}`, kind: 'question', actionable: false }
  return undefined
}

export const pastOptions = (transcript: readonly DecisionTurn[], turn: DecisionTurn, open: RoomDecision | undefined): readonly string[] =>
  turn.options?.length && !(open?.options.length === turn.options.length && transcript.filter(one => !one.sent && !one.card && !one.progress).at(-1) === turn) ? turn.options : []

export const waitingRooms = (rooms: readonly (DecisionRoom & { turns: readonly DecisionTurn[] })[], jobs: readonly DecisionJob[], gates: (room: string) => number): string[] =>
  rooms.filter(room => roomDecision(room, room.turns, jobs, gates(room.id))?.actionable).map(room => room.id)

export function answerDecision(resolved: Set<string>, decision: RoomDecision | undefined, text: string, send: (text: string) => void): boolean {
  if (decision?.choice) {
    if (resolved.has(decision.choice)) return false
    resolved.add(decision.choice)
  }
  send(text)
  return true
}
