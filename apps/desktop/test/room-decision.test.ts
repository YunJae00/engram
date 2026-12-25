import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { appendBotTurn, listRows, readBotTranscript, type ListInput, type VaultPaths } from 'core'
import { answerDecision, approvalView, awaitingEmployees, pastOptions, roomDecision, roomShown, visibleGates, waitingRooms, type ApprovalView, type DecisionJob, type DecisionTurn, type RoomDecision } from '../src/shared/task-waits.js'
import { ChoiceCard } from '../src/renderer/src/components/Choices.js'
import { rowPreview, rowWaiting } from '../src/renderer/src/list/rowLine.js'

vi.mock('../src/renderer/src/i18n.js', () => ({ t: (key: string, vars?: Record<string, string>) => vars ? `${key}:${Object.values(vars).join(',')}` : key }))
vi.mock('../src/renderer/src/lib/threadLang.js', () => ({ displayTaskAnswer: (text: string) => text, threadT: () => (key: string, vars?: Record<string, unknown>) => vars ? `${key}:${Object.values(vars).join(',')}` : key }))

const at = (n: number) => `2026-12-14T09:00:${String(n).padStart(2, '0')}.000Z`
const user = (text: string, n: number): DecisionTurn => ({ id: `u${n}`, role: 'user', text, at: at(n) })
const asked = (text: string, n: number, options?: string[]): DecisionTurn => ({ id: `q${n}`, role: 'assistant', text, at: at(n), ...(options ? { options } : {}) })
const job = (id: string, more: Partial<DecisionJob> = {}): DecisionJob => ({ id, botId: 'b1', state: 'waiting', approvals: [], ...more })
const approval = (id: string, answer?: string) => ({ id, ...(answer ? { answer } : {}) })
const room = (busy = false, id = 'b1') => ({ id, busy })
const WHEN = ['오전 열 시', '오후 두 시', '저녁 일곱 시', '내일 아침', '모레 아침', '다음 주']

it('a turn whose reply is the last thing in the room draws no status card, whatever left its task waiting; with no reply shown, or a card still to answer, the card stays', () => {
  const waiting = job('t7'), reply = asked('온실 열쇠가 어디 있는지 몰라서 못 열었어요. 관리실 번호를 알려 주실래요?', 2)
  const said = roomShown(room(), [user('온실 문 열어 두고 물 줘', 1), reply])
  expect(said.question).toBe(reply.text)
  expect(approvalView(waiting, said)).toBe('hidden')
  expect(approvalView(waiting)).toBe('status')
  expect(approvalView(waiting, roomShown(room(true), [user('온실 문 열어 두고 물 줘', 1), reply]))).toBe('status')
  expect(approvalView(job('t8', { approvals: [approval('a1')] }), said)).toBe('actions')
  expect(roomDecision(room(), [user('온실 문 열어 두고 물 줘', 1), reply], [waiting], 0)).toBeUndefined()
})

describe('roomDecision: one projection for the row, the marker and the room', () => {
  const kinds = {
    plain: { turns: [user('수영 강습 등록해줘', 1), asked('어느 지점으로 할까요?', 2)], jobs: [job('t1', { question: '어느 지점으로 할까요?' })] },
    open: { turns: [user('수영 강습 등록해줘', 1), asked('몇 시 반으로 할까요?', 2, WHEN.slice(0, 3))], jobs: [job('t1', { question: '몇 시 반으로 할까요?' })] },
    repeated: { turns: [asked('몇 시 반으로 할까요?', 1, WHEN.slice(0, 2)), user('잘 모르겠어', 2), asked('몇 시 반으로 할까요?', 3, WHEN.slice(0, 2))], jobs: [job('t1', { question: '몇 시 반으로 할까요?' })] },
    abandoned: { turns: [asked('몇 시 반으로 할까요?', 1, WHEN.slice(0, 2)), user('아 그건 됐고 날씨 알려줘', 2)], jobs: [job('t1', { state: 'stopped' })] },
  } as const
  const older = job('t0', { approvals: [approval('a-old')] })
  const failed: DecisionTurn = { role: 'assistant', text: '연결이 끊겼어요.', at: at(9), error: true }
  const cardBefore = (task: DecisionJob, failureShown: boolean, question: string): ApprovalView => {
    const pending = task.approvals.filter(one => !one.answer)
    const hidden = !['running', 'waiting', 'failed'].includes(task.state)
      || (task.state === 'failed' && (failureShown || !!question))
      || (task.state === 'waiting' && !task.question && !pending.length && !!question)
      || (!!task.question && task.question.trim() === question.trim())
      || (task.state === 'running' && !pending.length)
      || awaitingEmployees(task)
    return hidden ? 'hidden' : !pending.length || !!task.question ? 'status' : 'actions'
  }
  for (const [kind, shape] of Object.entries(kinds)) for (const twoJobs of [false, true]) for (const approvals of [0, 1, 3]) for (const friend of [false, true]) for (const teammate of [false, true]) for (const busy of [false, true]) for (const ending of ['as-is', 'failed', 'failed-error'] as const) for (const gates of [0, 1, 3]) {
    const label = JSON.stringify({ kind, twoJobs, approvals, friend, teammate, busy, ending, gates })
    it(`row <=> actionable surface ${label}`, () => {
      const id = friend ? `friend-${'c'.repeat(16)}` : 'b1'
      const turns = ending === 'failed-error' ? [...shape.turns, failed] : shape.turns
      const newest = { ...shape.jobs[0]!, botId: id, ...(ending === 'as-is' ? {} : { state: 'failed' }), approvals: Array.from({ length: approvals }, (_, i) => approval(`a${i}`)), ...(approvals ? { question: undefined } : {}), ...(teammate ? { team: { members: [{ state: 'waiting' }] } } : {}) }
      const jobs = [...(twoJobs ? [{ ...older, botId: id }] : []), newest]
      const here = { ...room(busy, id), friend }
      const decision = roomDecision(here, turns, jobs, gates)
      const shown = roomShown(here, turns)
      const last = turns.at(-1)!
      expect(shown, label).toEqual({ failure: ending === 'failed-error', question: !busy && last.role === 'assistant' && !last.error ? last.text : '' })
      const view = approvalView(newest, { ...shown, repeats: !!newest.question && newest.question.trim() === shown.question.trim() })
      expect(view, label).toBe(cardBefore(newest, shown.failure, shown.question))
      const gated = view === 'actions' || gates > 0
      expect(view === 'actions', label).toBe(approvals > 0 && newest.state !== 'stopped' && !(newest.state === 'failed' && (shown.failure || !!shown.question)))
      const choice = !busy && !friend && ending !== 'failed-error' && (kind === 'open' || kind === 'repeated')
      if (gated) expect(decision, label).toMatchObject({ kind: 'approval', actionable: true, room: id })
      else if (choice) expect(decision, label).toMatchObject({ kind: 'choice', actionable: true, room: id, question: '몇 시 반으로 할까요?' })
      else if (shown.question && newest.question) expect(decision, label).toMatchObject({ kind: 'question', actionable: false, options: [] })
      else expect(decision, label).toBeUndefined()
      if (decision?.kind === 'approval') expect(decision.id, label).toBe(`approval:t1:${view === 'actions' ? newest.approvals.map(one => one.id).join(',') : ''}`)
      if (decision) expect(!!decision.waitingPart, label).toBe(teammate && decision.actionable)
      const waiting = waitingRooms([{ id, busy, friend, turns }], jobs, () => gates)
      expect(waiting, label).toEqual(decision?.actionable ? [id] : [])
      expect(waitingRooms([{ id, busy, friend, turns }], jobs, () => 0), label).toEqual(view === 'actions' || choice ? [id] : [])
      const input: ListInput = { bots: friend ? [] : [{ id, name: '오픈어스', createdAt: at(0), turns }], circle: friend ? [{ friend: 'f1', owner: '민호', connected: true }] : [], friends: friend ? [{ room: id, friend: 'f1', name: '민호 봇', owner: '민호', connected: true, tells: true, turns }] : [], working: busy ? [id] : [], waiting, seen: {}, since: at(0) }
      const row = listRows(input).chats[0]!
      expect(!!row.waiting, label).toBe(!!decision?.actionable)
      expect(rowWaiting(row), label).toBe(decision?.actionable ? 'list.waiting' : '')
      const lined = listRows({ ...input, queued: { [id]: 2 } }).chats[0]!
      expect(rowWaiting(lined), label).toBe(decision?.actionable ? 'list.waiting' : busy ? '' : 'list.queued:2')
      expect(rowPreview(row), label).toBe(rowPreview(listRows({ ...input, waiting: [] }).chats[0]!))
      const card = ChoiceCard({ decision, lang: 'ko', entered: false, onPick: () => undefined })
      expect(card === null, label).toBe(!decision?.options.length)
      if (kind === 'plain') expect(card, label).toBeNull()
    })
  }

  it.each([
    ['a press gate in this room', 'bot-b1', [{ type: 'press:ask', channel: 'bot-b1' }], false, 1],
    ['a press gate in another room', 'bot-b1', [{ type: 'press:ask', channel: 'bot-b2' }], false, 0],
    ['the submit gate the room shows is the latest one', 'bot-b1', [{ type: 'routine:submit', channel: 'bot-b1' }, { type: 'routine:submit', channel: 'bot-b2' }], false, 0],
    ['a submit gate and a press gate', 'bot-b1', [{ type: 'press:ask', channel: 'bot-b1' }, { type: 'routine:submit', channel: 'bot-b1' }], false, 2],
    ['a permission card alone', 'bot-b1', [], true, 1],
    ['all three', 'bot-b1', [{ type: 'routine:step', channel: 'bot-b1' }, { type: 'press:ask', channel: 'bot-b1' }, { type: 'routine:submit', channel: 'bot-b1' }], true, 3],
    ['nothing waiting', 'bot-b1', [{ type: 'routine:step', channel: 'bot-b1' }], false, 0],
  ] as const)('counts the gates a room shows: %s', (_name, channel, waiting, permission, count) => {
    expect(visibleGates(channel, waiting, permission)).toBe(count)
  })

  it('gives a repeated question with the same options a new id each time it is asked', () => {
    const first = roomDecision(room(), kinds.repeated.turns.slice(0, 1), kinds.repeated.jobs, 0)!
    const again = roomDecision(room(), kinds.repeated.turns, kinds.repeated.jobs, 0)!
    expect([first.question, first.options]).toEqual([again.question, again.options])
    expect(first.id).not.toBe(again.id)
    expect(roomDecision(room(), kinds.repeated.turns, kinds.repeated.jobs, 0)!.id).toBe(again.id)
  })

  it.each([1, 2, 3, 4, 5, 6])('offers at most four of %i options on the card and leaves the stored question whole', count => {
    const turns = [asked('언제가 좋으세요?', 1, WHEN.slice(0, count))]
    const decision = roomDecision(room(), turns, [], 0)!
    expect(decision.options).toEqual(WHEN.slice(0, Math.min(count, 4)))
    expect(turns[0]!.options).toEqual(WHEN.slice(0, count))
    expect(pastOptions(turns, turns[0]!, decision)).toEqual(count > 4 ? WHEN.slice(0, count) : [])
    expect(pastOptions([...turns, user('나중에 정할게', 2)], turns[0]!, undefined)).toEqual(WHEN.slice(0, count))
  })

  it('counts permission, press and submit gates as an actionable approval without choosing among them', () => {
    expect(roomDecision(room(true), [user('결제 페이지 열어줘', 1)], [job('t1', { state: 'running' })], 2)).toMatchObject({ kind: 'approval', actionable: true })
    expect(roomDecision(room(true), [user('결제 페이지 열어줘', 1)], [job('t1', { state: 'running' })], 0)).toBeUndefined()
  })

  it('keeps an approval above an offered choice and never drops the choice the room still shows', () => {
    const turns = [asked('어느 카드로 낼까요?', 1, ['회사 카드', '개인 카드'])]
    const decision = roomDecision(room(), turns, [job('t1', { approvals: [approval('a1'), approval('a2')] })], 0)!
    expect(decision).toMatchObject({ kind: 'approval', options: ['회사 카드', '개인 카드'], question: '어느 카드로 낼까요?' })
    expect(ChoiceCard({ decision, lang: 'ko', entered: false, onPick: () => undefined })).not.toBeNull()
  })

  it('an offered choice keeps one identity while the approvals beside it are answered one by one', () => {
    const turns = [asked('어느 카드로 낼까요?', 1, ['회사 카드', '개인 카드'])]
    const seen = [[approval('a1'), approval('a2')], [approval('a1', 'decline'), approval('a2')], [approval('a1', 'decline'), approval('a2', 'approve')]].map(approvals => roomDecision(room(), turns, [job('t1', { approvals })], 0)!)
    expect(seen.map(one => one.kind)).toEqual(['approval', 'approval', 'choice'])
    expect(new Set(seen.map(one => one.id)).size).toBe(3)
    expect(new Set(seen.map(one => one.choice))).toEqual(new Set(['choice:b1:q1']))
    expect(roomDecision(room(), [user('결제해줘', 1)], [job('t1', { approvals: [approval('a1')] })], 0)).not.toHaveProperty('choice')
    const cards = seen.map(decision => ChoiceCard({ decision, lang: 'ko', entered: false, onPick: () => undefined }) as unknown as { props: { 'data-decision': string; children: { key: string } } })
    expect(new Set(cards.map(card => card.props.children.key)).size).toBe(1)
    expect(new Set(cards.map(card => card.props['data-decision'])).size).toBe(1)
    const sent: string[] = [], resolved = new Set<string>()
    for (const decision of seen) answerDecision(resolved, decision, '회사 카드', text => { sent.push(text) })
    expect(sent).toEqual(['회사 카드'])
  })

  it('routes a teammate\'s wait to the lead room only', () => {
    const jobs = [job('t1', { team: { members: [{ state: 'waiting' }] }, question: '어느 지점으로 할까요?' })]
    const turns = [asked('어느 지점으로 할까요?', 1, ['강남', '잠실'])]
    expect(waitingRooms([{ id: 'b1', busy: false, turns }, { id: 'b2', busy: false, turns: [user('지점 알아봐줘', 1)] }], jobs, () => 0)).toEqual(['b1'])
  })
})

describe('a choice is the stored question it came from', () => {
  const question = { role: 'assistant' as const, text: '어느 요일이 좋으세요?', options: ['토요일', '일요일'], at: at(5) }
  const scratch = async (): Promise<VaultPaths> => {
    const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
    await mkdir(root, { recursive: true })
    return { cache: join(await mkdtemp(join(root, 'engram-choice-')), '.engram') } as unknown as VaultPaths
  }
  const walk = async (paths: VaultPaths, between: () => Promise<void>) => {
    const sent: string[] = [], resolved = new Set<string>()
    const first = roomDecision(room(), await readBotTranscript(paths, 'b1'), [], 0)!
    expect(answerDecision(resolved, first, '토요일', text => { sent.push(text) })).toBe(true)
    await between()
    const again = roomDecision(room(), await readBotTranscript(paths, 'b1'), [], 0)!
    expect([again.kind, again.question, again.options]).toEqual(['choice', first.question, first.options])
    expect(again.choice).toBeTruthy()
    expect(again.choice).not.toBe(first.choice)
    expect(again.id).not.toBe(first.id)
    expect(ChoiceCard({ decision: again, lang: 'ko', entered: false, onPick: () => undefined })).not.toBeNull()
    expect(roomDecision(room(), await readBotTranscript(paths, 'b1'), [], 0)!.choice).toBe(again.choice)
    expect(roomDecision(room(), (await readBotTranscript(paths, 'b1')).slice(0, 1), [], 0)!.choice).toBe(first.choice)
    expect(answerDecision(resolved, again, '일요일', text => { sent.push(text) })).toBe(true)
    expect(answerDecision(resolved, again, '일요일', text => { sent.push(text) })).toBe(false)
    expect(sent).toEqual(['토요일', '일요일'])
  }

  it('two identical questions recorded in the same millisecond are two choices, and answering the first leaves the second showing and answerable after a reload', async () => {
    const paths = await scratch()
    await appendBotTurn(paths, 'b1', question)
    await walk(paths, async () => {
      await appendBotTurn(paths, 'b1', { role: 'user', text: '토요일', at: question.at })
      await appendBotTurn(paths, 'b1', question)
    })
    const stored = await readBotTranscript(paths, 'b1')
    expect(stored.map(turn => turn.at)).toEqual([question.at, question.at, question.at])
    expect(new Set(stored.map(turn => turn.id)).size).toBe(3)
  })

  it('questions stored before turns had ids get one from their place in the file, the same on every read and after later writes', async () => {
    const paths = await scratch()
    await mkdir(join(paths.cache, 'bot-chats'), { recursive: true })
    const old = [question, { role: 'user', text: '토요일', at: question.at }, question].map(turn => JSON.stringify(turn))
    await writeFile(join(paths.cache, 'bot-chats', 'b1.jsonl'), `${old[0]}\n`)
    await walk(paths, () => writeFile(join(paths.cache, 'bot-chats', 'b1.jsonl'), `${old.join('\n')}\n`))
    const before = (await readBotTranscript(paths, 'b1')).map(turn => turn.id)
    expect(new Set(before).size).toBe(3)
    await appendBotTurn(paths, 'b1', { role: 'user', text: '일요일', at: question.at })
    expect((await readBotTranscript(paths, 'b1')).map(turn => turn.id).slice(0, 3)).toEqual(before)
    expect((await readBotTranscript(paths, 'b1', 2)).map(turn => turn.id)[0]).toBe(before[2])
  })

  it('a question with no stored id offers no card rather than borrowing its time or its words', () => {
    expect(roomDecision(room(), [{ role: 'assistant', text: question.text, options: question.options, at: question.at }], [], 0)).toBeUndefined()
  })
})

describe('answering a decision', () => {
  const decision = (id: string): RoomDecision => ({ id, choice: id, room: 'b1', kind: 'choice', question: '언제가 좋으세요?', options: ['오전', '오후'], actionable: true })
  it('sends the reply once however it arrives: click, number key or typed text', () => {
    const sent: string[] = [], resolved = new Set<string>()
    const send = (text: string) => { sent.push(text) }
    expect(answerDecision(resolved, decision('choice:b1:0:x'), '오전', send)).toBe(true)
    expect(answerDecision(resolved, decision('choice:b1:0:x'), '오전', send)).toBe(false)
    expect(answerDecision(resolved, decision('choice:b1:0:x'), '아무 때나 좋아요', send)).toBe(false)
    expect(answerDecision(resolved, decision('choice:b1:2:y'), '오후', send)).toBe(true)
    expect(answerDecision(resolved, undefined, '그냥 물어본 거예요', send)).toBe(true)
    expect(sent).toEqual(['오전', '오후', '그냥 물어본 거예요'])
  })

  it('draws one full-width card with numbered options, each picking its own text', () => {
    const picked: string[] = []
    const card = ChoiceCard({ decision: decision('choice:b1:0:x'), lang: 'ko', entered: true, onPick: text => picked.push(text) }) as unknown as { props: { children: { props: { children: { key: string; props: { onClick(): void; 'data-key': string } }[] } } } }
    const buttons = card.props.children.props.children
    expect(buttons.map(button => button.props['data-key'])).toEqual(['1', '2'])
    buttons[1]!.props.onClick()
    expect(picked).toEqual(['오후'])
  })
})
