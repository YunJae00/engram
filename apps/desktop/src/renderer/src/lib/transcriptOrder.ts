import type { ChatTurnDto } from '../../../shared/types.js'

const isAnswer = (turn: ChatTurnDto): boolean => turn.role === 'assistant' && !turn.progress
const isProgress = (turn: ChatTurnDto): boolean => turn.role === 'assistant' && !!turn.progress

export function shownTurns<T extends ChatTurnDto>(list: T[]): (T | null)[] {
  const out: (T | null)[] = [...list]
  let from = 0
  for (let j = 0; j < list.length; j++) {
    const answer = list[j]!
    if (!isAnswer(answer)) continue
    const opening = (i: number): boolean => isProgress(list[i]!) && answer.text.startsWith(list[i]!.text)
    let first = from
    while (first < j && !opening(first)) first++
    if (list.slice(first + 1, j).some(turn => turn.role === 'user')) {
      const start = list.findIndex((turn, i) => i >= first && i < j && opening(i) && !!turn.text.trim())
      if (start >= 0) {
        for (let i = start; i < j; i++) if (opening(i)) out[i] = null
        out[start] = answer
        out[j] = null
      }
    } else {
      for (let i = from; i < j; i++) if (opening(i)) out[i] = null
    }
    from = j + 1
  }
  return out
}

export function askOrder<T extends ChatTurnDto>(list: T[], late?: T[]): T[] {
  const out: T[] = [], held: T[][] = []
  const said = (turn: T): boolean => turn.role === 'user' && !!turn.aside
  const ownTurn = (at: number): boolean => {
    let answers = 0, after = 0, i = at + 1
    for (; i < list.length && !(list[i]!.role === 'user' && !list[i]!.aside); i++) { if (isAnswer(list[i]!)) answers++; else if (said(list[i]!)) after++ }
    return after < answers - 1 || !!late && i === list.length && answers === 0
  }
  for (const [at, turn] of list.entries()) {
    if (said(turn) && ownTurn(at)) { held.push([turn]); continue }
    if (turn.role === 'assistant' && turn.aside && held.length && at > 0 && held.at(-1)!.at(-1) === list[at - 1]) { held.at(-1)!.push(turn); continue }
    if (turn.role === 'user' && !turn.aside) out.push(...held.splice(0).flat())
    let to = out.length
    if (isProgress(turn) && !turn.aside && turn.at) while (to > 0 && out[to - 1]!.aside && (out[to - 1]!.at ?? '') > turn.at) to--
    if (to < out.length) { out.splice(to, 0, turn); continue }
    out.push(turn)
    if (isAnswer(turn) && held.length) out.push(...held.shift()!)
  }
  if (!late) return [...out, ...held.flat()]
  late.push(...held.flat())
  return out
}
