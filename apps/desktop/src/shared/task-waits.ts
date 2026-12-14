interface WaitingTask { state: string; question?: string | undefined; approvals: readonly { answer?: unknown }[]; awaitingEmployees?: boolean | undefined }
export const awaitingEmployees = (task: WaitingTask): boolean =>
  task.state === 'waiting' && !task.question && !task.approvals.some(approval => !approval.answer) && task.awaitingEmployees === true

export interface DecisionTurn { role: string; text: string; at?: string; options?: readonly string[]; error?: boolean; streaming?: boolean; progress?: boolean; sent?: unknown }
export interface DecisionJob { id: string; botId: string; state: string; question?: string | undefined; approvals: readonly { id: string; answer?: unknown }[]; team?: { members: readonly { state: string }[] } | undefined }
export interface RoomDecision { id: string; room: string; kind: 'approval' | 'choice' | 'question'; question: string; options: string[]; actionable: boolean; waitingPart?: true }

const CARD_OPTIONS = 4
const GATED = ['running', 'waiting', 'failed']

export function roomDecision(room: { id: string; busy: boolean; friend?: boolean }, transcript: readonly DecisionTurn[], jobs: readonly DecisionJob[], gates: number): RoomDecision | undefined {
  const job = jobs.filter(one => one.botId === room.id).at(-1)
  const said = transcript.filter(turn => !turn.sent && !turn.progress)
  const last = said.at(-1), shown = !room.busy && last?.role === 'assistant' && !last.streaming && !last.error ? last : undefined
  const pending = job && GATED.includes(job.state) && !job.question ? job.approvals.filter(one => !one.answer) : []
  const options = room.friend ? [] : (shown?.options ?? []).slice(0, CARD_OPTIONS)
  const base = { room: room.id, question: shown?.text ?? '', options }
  const part = job?.team?.members.some(member => member.state === 'waiting') ? { waitingPart: true as const } : {}
  if (pending.length || gates > 0) return { ...base, ...part, id: `approval:${job?.id ?? room.id}:${pending.map(one => one.id).join(',')}`, kind: 'approval', actionable: true }
  if (shown && options.length) return { ...base, ...part, id: `choice:${room.id}:${shown.at ?? said.length}`, kind: 'choice', actionable: true }
  if (shown && job?.question) return { ...base, id: `question:${job.id}`, kind: 'question', actionable: false }
  return undefined
}

export const pastOptions = (transcript: readonly DecisionTurn[], turn: DecisionTurn, open: RoomDecision | undefined): readonly string[] =>
  turn.options?.length && !(open?.options.length === turn.options.length && transcript.filter(one => !one.sent && !one.progress).at(-1) === turn) ? turn.options : []

export const waitingRooms = (rooms: readonly { id: string; busy: boolean; friend?: boolean; turns: readonly DecisionTurn[] }[], jobs: readonly DecisionJob[]): string[] =>
  rooms.filter(room => roomDecision(room, room.turns, jobs, 0)?.actionable).map(room => room.id)

export function answerDecision(resolved: Set<string>, decision: RoomDecision | undefined, text: string, send: (text: string) => void): boolean {
  if (decision?.options.length) {
    if (resolved.has(decision.id)) return false
    resolved.add(decision.id)
  }
  send(text)
  return true
}
