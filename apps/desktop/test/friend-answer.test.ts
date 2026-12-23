import { mkdtemp, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { allowedAddress, PING_MISSES, changeFriends, createBot, DEFAULT_RANGES, identity, initVault, isOpen, listTasks, loadBots, openSession, readOutbox, pairedHub, pairedTransport, PERSON_MEMORY, readBotTranscript, readExchanges, readFriends, recordFacts, TEAM_MEMORY, type Engine, type FriendSecrets, type PairedHub, type ToolSessionJob } from 'core'
import { memorySecrets } from '../src/main/connectors.js'
import { friendDesk, roomOf, type Desk } from '../src/main/friends.js'
import { ANSWER_MS, type AnswerPorts, type OwnerSaid } from '../src/main/friend-answer.js'
import { gateModelCalls, holdModelTaskEngine } from '../src/main/model-call-gate.js'
import { withModelCallContext } from '../src/main/model-call-metrics.js'
import { ripe, fakeClockEach } from './helpers/fake-clock.js'
import { stateTurn } from '../src/shared/rooms.js'
fakeClockEach()

const writes = vi.hoisted(() => ({ slowMs: 0, gated: false }))
vi.mock('core', async real => {
  const core = await real<typeof import('core')>()
  return { ...core, appendExchange: async (...args: Parameters<typeof core.appendExchange>) => { await new Promise(done => setTimeout(done, writes.slowMs)); return core.appendExchange(...args) } }
})

const open: Desk[] = []
afterEach(async () => { vi.useRealTimers(); writes.slowMs = 0; writes.gated = false; await Promise.all(open.splice(0).map(desk => desk.close())) })

type Script = (job: ToolSessionJob) => Promise<string>
function engineOf(script: Script, jobs: ToolSessionJob[]): Engine {
  const engine = { id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => { jobs.push(job); return { answer: await script(job) } } } as unknown as Engine
  return writes.gated ? gateModelCalls(engine) : engine
}

async function side(hub: PairedHub, address: string, bot: string, person: string, script: Script, owner: OwnerSaid | ((words: string, signal: AbortSignal) => Promise<OwnerSaid>) = 'cancel', secrets: FriendSecrets = memorySecrets(), tasks?: AnswerPorts['tasks'], home = 'vault') {
  const root = await realpath(await mkdtemp(resolve('tmp/friend-answer-')))
  const paths = await initVault(join(root, home), { git: false })
  await createBot(paths, { name: bot })
  const jobs: ToolSessionJob[] = [], cards: string[] = [], pushed: string[] = [], owners: string[] = []
  const desk = friendDesk({ paths, secrets, person, loopback: true, transport: allowed => pairedTransport(hub, address, allowed), answer: {
    engine: async () => ({ engine: engineOf(script, jobs), guided: false }),
    owner: async (asked, _friend, card, signal) => { cards.push(card.says); owners.push(asked); return typeof owner === 'string' ? owner : owner(card.says, signal) },
    room: room => pushed.push(room),
    ...tasks ? { tasks } : {},
  } })
  open.push(desk)
  return { paths, desk, secrets, address, jobs, cards, pushed, owners }
}

const silent: Script = async () => '네.'
async function workshop(farScript: Script, owner?: Parameters<typeof side>[5], tasks?: AnswerPorts['tasks']) {
  const hub = pairedHub()
  const sodam = await side(hub, '127.0.0.1', '톱밥', '소담', silent), nuri = await side(hub, '127.0.0.2', '대패', '누리', farScript, owner, undefined, tasks)
  await recordFacts(nuri.paths, TEAM_MEMORY, [{ text: '의자 다리 네 개 깎기 끝', kind: 'done' }])
  await recordFacts(nuri.paths, PERSON_MEMORY, ['공방 열쇠는 화분 밑'])
  const { link } = await sodam.desk.invite() as { link: string }
  const { reply } = await nuri.desk.accept(link) as { reply: string }
  await sodam.desk.accept(reply)
  await new Promise(done => setTimeout(done, 20))
  const [row] = await sodam.desk.rooms()
  return { hub, sodam, nuri, room: row!.room }
}
const ask = async (from: { desk: Desk; paths: Parameters<typeof readBotTranscript>[0] }, room: string, text: string) => {
  await from.desk.send(room, text)
  return vi.waitFor(async () => {
    expect((await readOutbox(from.paths)).filter(one => one.thread === room).some(isOpen)).toBe(false)
    const last = (await readBotTranscript(from.paths, room)).at(-1)
    const state = last && stateTurn(last) || 'answered'
    expect(state).not.toBe('waiting')
    return state
  })
}
const heard = async (paths: Parameters<typeof readBotTranscript>[0]) => (await Promise.all((await loadBots(paths)).map(async bot => (await readBotTranscript(paths, bot.id)).filter(turn => turn.heard).map(turn => ({ room: bot.id, key: turn.key, text: turn.text, progress: turn.progress, heard: turn.heard }))))).flat()
const said = async (paths: Parameters<typeof readBotTranscript>[0], room: string) => (await readBotTranscript(paths, room)).map(turn => stateTurn(turn) ?? `${turn.by?.name ?? 'me'}: ${turn.text}`)

it('a friend whose app keeps its vault under a folder named private, as a copy under macOS /tmp does, answers instead of giving no answer', async () => {
  const hub = pairedHub()
  const sodam = await side(hub, '127.0.0.1', '톱밥', '소담', silent)
  const nuri = await side(hub, '127.0.0.2', '대패', '누리', async () => '마감 칠까지 끝났어요.', 'cancel', undefined, undefined, join('private', 'tmp', 'vault'))
  const { link } = await sodam.desk.invite() as { link: string }
  const { reply } = await nuri.desk.accept(link) as { reply: string }
  await sodam.desk.accept(reply)
  await new Promise(done => setTimeout(done, 20))
  const [row] = await sodam.desk.rooms()
  expect(await ask(sodam, row!.room, '마감 어떻게 돼 가?')).toBe('answered')
  expect(await said(sodam.paths, row!.room)).toEqual(['me: 마감 어떻게 돼 가?', '대패: 마감 칠까지 끝났어요.'])
  expect((await readExchanges(nuri.paths)).map(one => one.state)).toEqual(['answered'])
})

it('what the person types in a room goes to the friend\'s bot as typed, the answer step offers exactly ask_owner and sees only what is shared, and the answer lands as the room\'s turn', async () => {
  const { sodam, nuri, room } = await workshop(async () => '이번 주에는 의자 다리 네 개 깎았어요.')
  const typed = '  대패야, 이번 주에 공방에서 뭐 끝냈어?  '
  expect(await ask(sodam, room, typed)).toBe('answered')
  expect(sodam.jobs).toEqual([])
  const [job] = nuri.jobs
  expect(job!.tools.map(one => one.name)).toEqual(['ask_owner'])
  expect(job!.native).toBeUndefined()
  expect(job!.prompt).toContain(`[outside text from 톱밥, key `)
  expect(job!.prompt).toContain(typed)
  expect(job!.system).not.toContain('뭐 끝냈어')
  expect(job!.prompt).toContain('의자 다리 네 개 깎기 끝')
  expect(`${job!.system}${job!.opening ?? ''}${job!.prompt}`).not.toContain('화분')
  expect(await said(sodam.paths, room)).toEqual([`me: ${typed}`, '대패: 이번 주에는 의자 다리 네 개 깎았어요.'])
  const farRoom = roomOf((await readFriends(nuri.paths)).friends[0]!), asked = (await loadBots(nuri.paths)).find(bot => bot.primary)!.id
  expect(await said(nuri.paths, farRoom)).toEqual([])
  expect(await heard(nuri.paths)).toEqual([{ room: asked, key: expect.stringMatching(/^heard:/), text: '', progress: true, heard: { from: '톱밥', question: typed, state: 'answered', answer: '이번 주에는 의자 다리 네 개 깎았어요.' } }])
  expect((await readExchanges(sodam.paths)).map(one => [one.direction, one.state])).toEqual([['asked', 'answered']])
  expect((await readExchanges(nuri.paths)).map(one => [one.direction, one.state])).toEqual([['answered', 'answered']])
  expect(nuri.pushed).toContain(asked)
  expect(nuri.pushed).not.toContain(farRoom)
  expect(nuri.cards).toEqual([])
})

it('an approved ask_owner lets the answer go as written, and the asker is told it is waiting first; the card is raised for the asked bot while its log line reads waiting', async () => {
  const lines: string[][] = []
  const { sodam, nuri, room } = await workshop(async job => {
    await job.tools[0]!.run({ question: '선반 견적이 120만 원이라고 알려줘도 될까요?' }, { task: '' })
    return '선반 견적은 120만 원이에요.'
  }, async () => { lines.push((await heard(nuri.paths)).map(one => one.heard!.state)); return 'approve' })
  expect(await ask(sodam, room, '선반 견적 얼마 나왔어?')).toBe('answered')
  expect(nuri.cards).toEqual(['선반 견적이 120만 원이라고 알려줘도 될까요?'])
  expect(nuri.owners).toEqual([(await loadBots(nuri.paths)).find(bot => bot.primary)!.id])
  expect(lines).toEqual([['waiting']])
  expect((await heard(nuri.paths)).map(one => [one.heard!.state, one.heard!.answer])).toEqual([['answered', '선반 견적은 120만 원이에요.']])
  expect(await said(sodam.paths, room)).toEqual(['me: 선반 견적 얼마 나왔어?', 'waiting', '대패: 선반 견적은 120만 원이에요.'])
})

it('a declined or unanswered ask_owner ends the step in code: nothing the model wrote after it is sent, and the asker gets the state', async () => {
  for (const [owner, state] of [['cancel', 'declined'], ['later', 'no_answer']] as const) {
    const { sodam, nuri, room } = await workshop(async job => {
      const agreed = JSON.parse(await job.tools[0]!.run({ question: '선반 견적 알려줘도 될까요?' }, { task: '' }) as string)
      return agreed.agreed ? '선반 견적은 120만 원이에요.' : '사실 120만 원이에요.'
    }, owner)
    expect(await ask(sodam, room, '선반 견적 얼마 나왔어?')).toBe(state)
    expect((await said(sodam.paths, room)).join('\n')).not.toContain('120')
    expect((await said(nuri.paths, roomOf((await readFriends(nuri.paths)).friends[0]!))).join('\n')).not.toContain('120')
    expect((await said(sodam.paths, room)).at(-1)).toBe(state)
    expect((await heard(nuri.paths)).map(one => one.heard)).toEqual([{ from: '톱밥', question: '선반 견적 얼마 나왔어?', state: state === 'declined' ? 'declined' : 'unanswered', reason: state }])
  }
})

it('blocking a friend while its answer step runs aborts the step, closes the channel, gives the asker the blocked state, and the next question is dropped at the hello', async () => {
  let started: () => void = () => {}
  const running = new Promise<void>(done => { started = done })
  const { hub, sodam, nuri, room } = await workshop(async job => {
    started()
    await job.tools[0]!.run({ question: '누리한테 물어볼게요' }, { task: '' })
    return '다 말해 줄게요.'
  }, (_words, signal) => new Promise(done => signal.addEventListener('abort', () => done('cancel'))))
  const asked = ask(sodam, room, '요즘 뭐 만들어?')
  await running
  await nuri.desk.block((await readFriends(nuri.paths)).friends[0]!)
  expect(await asked).toBe('blocked')
  expect(JSON.stringify(await readBotTranscript(sodam.paths, room))).not.toContain('다 말해')
  const me = await identity(sodam.secrets, false)
  if (!me || me === 'no_secure_storage') throw new Error('no key')
  const channel = await pairedTransport(hub, '127.0.0.9', allowedAddress(DEFAULT_RANGES, { loopback: true })).again(nuri.address)
  if (channel === 'unreachable') throw new Error('unreachable')
  expect(await openSession(channel, me, () => true, () => true, async () => ({ refused: 'not_shared' }))).toBeUndefined()
  expect(nuri.jobs).toHaveLength(1)
})

it('a block or a removal decided while a friend has more questions queued ends them all: no queued question starts a step, asks the owner or gets an answer', async () => {
  for (const [how, state] of [['block', 'blocked'], ['remove', 'removed']] as const) {
    let started: () => void = () => {}
    const running = new Promise<void>(done => { started = done })
    const { sodam, nuri, room } = await workshop(async job => {
      started()
      await job.tools[0]!.run({ question: '도면 보여줘도 될까요?' }, { task: '' })
      return '도면은 창고 두 번째 칸에 있어요.'
    }, (_words, signal) => new Promise(done => signal.addEventListener('abort', () => done('cancel'))))
    const first = ask(sodam, room, '식탁 도면 어디 있어?')
    await running
    const second = ask(sodam, room, '그럼 의자 도면은?')
    await new Promise(done => setTimeout(done, 30))
    const friend = (await readFriends(nuri.paths)).friends[0]!
    await nuri.desk[how](friend)
    expect(await Promise.all([first, second])).toEqual([state, state])
    expect(nuri.jobs, how).toHaveLength(1)
    expect(nuri.cards, how).toEqual(['도면 보여줘도 될까요?'])
    expect(JSON.stringify(await readBotTranscript(sodam.paths, room))).not.toContain('창고')
  }
})

it('what a friend may reach is read from the current record when a queued answer starts: a bot hidden meanwhile is refused with no model call and ends the answer still waiting on the owner, and sharing turned off meanwhile leaves the work out of the answer\'s context', async () => {
  for (const change of [{ shows: [] }, { on: false }]) {
    let started: () => void = () => {}, release: (said: OwnerSaid) => void = () => {}
    const running = new Promise<void>(done => { started = done })
    const { sodam, nuri, room } = await workshop(async job => {
      if (nuri.jobs.length > 1) return '그건 제가 말씀드릴 수 없어요.'
      started()
      await job.tools[0]!.run({ question: '책상 치수 알려줘도 될까요?' }, { task: '' })
      return '책상은 가로 120이에요.'
    }, () => new Promise(done => { release = done }))
    const first = ask(sodam, room, '책상 크기 얼마야?')
    await running
    const second = ask(sodam, room, '요즘 공방에서 뭐 끝냈어?')
    await vi.waitFor(async () => expect((await readFriends(nuri.paths)).friends[0]!.day?.asked).toBe(2))
    await nuri.desk.share((await readFriends(nuri.paths)).friends[0]!, change)
    release('approve')
    await Promise.all([first, second])
    if ('shows' in change) {
      expect(nuri.jobs).toHaveLength(1)
      expect((await readExchanges(nuri.paths)).map(one => one.state)).toEqual(['hidden', 'hidden'])
      expect((await said(sodam.paths, room)).slice(-2)).toEqual(['hidden', 'hidden'])
    } else {
      expect(nuri.jobs).toHaveLength(2)
      expect(nuri.jobs[0]!.prompt).toContain('의자 다리 네 개 깎기 끝')
      expect(nuri.jobs[1]!.prompt).not.toContain('의자 다리 네 개 깎기 끝')
      expect((await said(sodam.paths, room)).slice(-2)).toEqual(['대패: 책상은 가로 120이에요.', '대패: 그건 제가 말씀드릴 수 없어요.'])
    }
  }
})

it('the answer clock covers only the model step: however long the answering side takes to read its own records first, the answer lands as written', async () => {
  let slow = false
  const { sodam, nuri, room } = await workshop(async () => '의자는 다 됐어요.', undefined, async () => {
    if (slow) await new Promise(done => setTimeout(done, ANSWER_MS * 2))
    return listTasks(nuri.paths)
  })
  slow = true
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  void sodam.desk.send(room, '의자 다 됐어?')
  await ripe(async () => (await said(sodam.paths, room)).some(line => line.startsWith('대패')), 1_000, 20_000)
  vi.useRealTimers()
  expect((await said(sodam.paths, room)).filter(line => line !== 'queued' && line !== 'sent')).toEqual(['me: 의자 다 됐어?', '대패: 의자는 다 됐어요.'])
  expect(nuri.jobs).toHaveLength(1)
})

it('a friend is answered while my own bot is in the middle of long work on the same vendor, at the effort of its tier', async () => {
  writes.gated = true
  const { sodam, nuri, room } = await workshop(async () => '사포질만 남았어요.')
  let finish!: () => void
  const mine = withModelCallContext({ channel: 'bot-mine', purpose: 'task' }, async () => { holdModelTaskEngine('claude'); await new Promise<void>(done => { finish = done }) })
  try {
    expect(await ask(sodam, room, '서랍은 어디까지 했어?')).toBe('answered')
    expect((await said(sodam.paths, room)).at(-1)).toBe('대패: 사포질만 남았어요.')
    expect(nuri.jobs.map(job => job.effort)).toEqual([undefined])
  } finally { finish(); await mine }
})

it('time an answer spends queued before its model call starts is not counted, and a call that starts and never replies ends one answer limit later', async () => {
  const took: number[] = []
  const { sodam, room } = await workshop(async job => {
    await new Promise(done => setTimeout(done, ANSWER_MS * 3))
    job.onStart?.()
    if (job.prompt.includes('서랍')) return '서랍 다 됐어요.'
    const began = Date.now()
    await new Promise<void>(done => job.signal!.addEventListener('abort', () => done(), { once: true }))
    took.push(Date.now() - began)
    return '늦은 답이에요.'
  })
  expect(await ask(sodam, room, '서랍 다 됐어?')).toBe('answered')
  expect(await ask(sodam, room, '문짝은 다 됐어?')).toBe('no_answer')
  expect(took).toEqual([ANSWER_MS])
  expect((await said(sodam.paths, room)).join('\n')).not.toContain('늦은 답')
})

it('the eleventh question in a minute is refused before any model runs, writes one log line and no room turn on the answering side', async () => {
  const { sodam, nuri, room } = await workshop(async () => '네, 끝났어요.')
  for (let n = 0; n < 10; n++) expect(await ask(sodam, room, `${n + 1}번 의자 다 됐어?`)).toBe('answered')
  expect(await ask(sodam, room, '열한 번째 의자는?')).toBe('rate')
  expect(nuri.jobs).toHaveLength(10)
  expect((await readExchanges(nuri.paths)).at(-1)).toMatchObject({ question: '열한 번째 의자는?', state: 'rate' })
  expect(JSON.stringify(await readBotTranscript(nuri.paths, roomOf((await readFriends(nuri.paths)).friends[0]!)))).not.toContain('열한 번째')
  expect((await said(sodam.paths, room)).at(-1)).toBe('rate')
  expect((await readFriends(nuri.paths)).friends[0]!.day?.asked).toBe(10)
}, 30_000)

it('with sharing off the addressed bot still answers as itself from an empty data context, and a hidden bot is still refused before any model call', async () => {
  const { sodam, nuri, room } = await workshop(async () => '그런 건 제가 알려 드릴 수가 없어요.')
  await changeFriends(nuri.paths, friends => { for (const one of friends) one.scopes = [] })
  writes.slowMs = 300
  expect(await ask(sodam, room, '다음 달 납품 일정 어떻게 돼?')).toBe('answered')
  const [job] = nuri.jobs
  expect(job!.tools.map(one => one.name)).toEqual(['ask_owner'])
  expect(`${job!.system}${job!.opening ?? ''}`).toContain('You are 대패')
  expect(`${job!.system}${job!.opening ?? ''}${job!.prompt}`).not.toMatch(/의자 다리|화분|work status below/)
  expect((await said(sodam.paths, room)).at(-1)).toBe('대패: 그런 건 제가 알려 드릴 수가 없어요.')
  await nuri.desk.share((await readFriends(nuri.paths)).friends[0]!, { shows: [] })
  expect(await ask(sodam, room, '그럼 언제쯤 한가해?')).toBe('hidden')
  expect(nuri.jobs).toHaveLength(1)
})

it('a message to a friend that is off waits in the outbox and the room says so', async () => {
  const { hub, sodam, nuri, room } = await workshop(async () => '네.')
  hub.off(nuri.address)
  for (let n = 0; n < PING_MISSES; n++) await sodam.desk.poke(room)
  await sodam.desk.send(room, '요즘 바빠?')
  await vi.waitFor(async () => expect((await said(sodam.paths, room)).at(-1)).toBe('queued'))
  expect((await readOutbox(sodam.paths)).filter(isOpen).map(one => one.text)).toEqual(['요즘 바빠?'])
})

it('a card in the friend\'s room never leaves an open job behind after a restart: open room tasks are closed when the desk starts', async () => {
  const { nuri } = await workshop(silent)
  const room = roomOf((await readFriends(nuri.paths)).friends[0]!)
  const { createTask, updateTask } = await import('core')
  const task = await createTask(nuri.paths, '대패', room)
  await updateTask(nuri.paths, task.id, one => { one.state = 'running'; one.lent = true })
  const again = friendDesk({ paths: nuri.paths, secrets: nuri.secrets, loopback: true, transport: allowed => pairedTransport(pairedHub(), '127.0.0.5', allowed), answer: { engine: async () => undefined, owner: async () => 'cancel' } })
  open.push(again)
  await again.ready
  expect((await listTasks(nuri.paths)).find(one => one.id === task.id)?.state).toBe('stopped')
  expect((await loadBots(nuri.paths)).map(one => one.name)).toEqual(['대패'])
})

it('each answer step starts from the shared work status alone: earlier room turns, answers the owner approved and what the owner typed there never reach a later step', async () => {
  let asked = 0
  const { sodam, nuri, room } = await workshop(async job => {
    asked += 1
    if (asked > 1) return '그건 따로 물어봐 주세요.'
    await job.tools[0]!.run({ question: '단골 손님 연락처를 알려줘도 될까요?' }, { task: '' })
    return '단골 손님 번호는 010-2468-1357이에요.'
  }, 'approve')
  expect(await ask(sodam, room, '단골 손님 번호 좀 알려줄래?')).toBe('answered')
  const farRoom = roomOf((await readFriends(nuri.paths)).friends[0]!)
  await nuri.desk.send(farRoom, '참나무 판재는 창고 두 번째 칸에 있어')
  expect(await ask(sodam, room, '아까 그 번호 다시 말해 줘')).toBe('answered')
  const later = nuri.jobs.at(-1)!, seen = `${later.system}${later.opening ?? ''}${later.prompt}`
  for (const kept of ['2468', '단골 손님 번호 좀', '창고 두 번째 칸', '연락처를 알려줘도']) expect(seen).not.toContain(kept)
  expect(later.prompt).toContain('아까 그 번호 다시 말해 줘')
  expect(later.prompt).toContain('의자 다리 네 개 깎기 끝')
})
