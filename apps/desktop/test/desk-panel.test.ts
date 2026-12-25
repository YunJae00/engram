import './helpers/as-mac.js'
import { expect, it } from 'vitest'
import type { Engine, EngineCwd, DeskSkills } from 'core'
import { deskRanNote } from 'core'
import { desktopAgentTools, irreversibleName } from '../src/main/desktop-agent.js'
import { useAppTool, vendorPlan } from '../src/main/desk-loop-tool.js'
import { desktopOptIn } from '../src/main/desktop-opt-in.js'
import { scriptedDesk, type ScriptedAction, type ScriptedApp } from '../src/main/scripted-desk.js'

const action = (over: Record<string, unknown>) => ({ do: 'press', id: null, name: null, role: null, text: null, reader: null, key: null, app: null, ...over })
const plan = (...actions: Record<string, unknown>[]) => ({ say: null, actions, vision: false, done: false })
const noSkills: DeskSkills = { find: async () => undefined, record: async () => undefined, failed: async () => undefined }
const SHEET = [{ name: '본문', type: 'TextArea', set: true }, { name: '저장', type: 'Button', press: true }, { name: '휴지통으로 이동', type: 'MenuItem', press: true }]
const CHOOSER = [{ name: '', type: 'TextField', set: true, value: '지난달 가계부' }, { name: '', type: 'TextField', set: true, value: '이사 견적' }, { name: '빈 문서로 시작', type: 'Button', press: true, opens: true }]

let scenes = 0
function scene(apps: ScriptedApp[], plans: unknown[], answer: 'approve' | 'cancel', over: { acted?(action: ScriptedAction): void; language?: string } = {}) {
  const asked: string[] = [], acted: ScriptedAction[] = [], lane = `bot-ledger${++scenes}`
  const machine = scriptedDesk(apps, one => { acted.push(one); over.acted?.(one) })
  const tools = desktopOptIn(desktopAgentTools(lane, machine.desk), { ask: async what => { asked.push(what.words); return answer } }, machine.desk)
  const engine: Engine = { id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), async *run() { yield { type: 'result', text: JSON.stringify(plans.shift() ?? { say: null, actions: [], vision: false, done: true }) } } }
  const tool = useAppTool({ channel: lane, tools, engine, available: () => true, plan: vendorPlan(engine, '/w' as EngineCwd), workdir: '/w' as EngineCwd, observation: machine.desk.quietSnapshot, windows: machine.desk.desktopWindows, said: () => new Promise(() => undefined), sound: () => new Promise(() => undefined), step: () => undefined, skills: noSkills, ended: () => undefined, ...over.language ? { language: over.language } : {} })
  return { tool, asked, acted, record: machine.record }
}
type Ran = { status: string; reason?: string; steps: { do: string; target?: string; delivery: string }[]; personWritesIn?: string }

it('an app that is not running is opened with its own new document, so the text is typed with no card and the chooser\'s button is never pressed', async () => {
  const { tool, asked, acted, record } = scene([{ name: '가계부', closed: true, panel: CHOOSER, controls: SHEET }], [plan(action({ do: 'open', app: '가계부' })), plan(action({ do: 'set', id: 'c1', text: '관리비 12만 원', reader: 'people' }))], 'cancel')
  const ran = JSON.parse(await tool.run({ goal: '가계부 열어서 관리비 12만 원 적어 줘' }, { task: 'ledger' })) as Ran
  expect(ran).toMatchObject({ status: 'done', steps: [{ do: 'open', delivery: 'delivered' }, { do: 'set', target: '본문', delivery: 'delivered' }] })
  expect(asked).toEqual([])
  expect(acted.map(one => `${one.do} ${one.control ?? one.app}`)).toEqual(['open 가계부', 'set 본문'])
  expect(record()['가계부']).toEqual({ values: { 본문: '관리비 12만 원', 저장: '', '휴지통으로 이동': '' }, presses: [] })
})

it('an app already sitting on its chooser keeps the rule: a button pressed while a field holds text asks first, and a decline presses nothing', async () => {
  const { tool, asked, acted, record } = scene([{ name: '가계부', panel: CHOOSER, controls: SHEET }], [plan(action({ id: 'c3' }))], 'cancel')
  const ran = JSON.parse(await tool.run({ app: '가계부', goal: '가계부에 관리비 12만 원 적어 줘' }, { task: 'ledger' })) as Ran
  expect(ran).toMatchObject({ status: 'blocked', reason: 'policy_denied' })
  expect(asked).toHaveLength(1)
  expect(asked[0]).toContain('빈 문서로 시작')
  expect(acted).toEqual([])
  expect(record()['가계부']!.presses).toEqual([])
})

it('a press that saves or moves something to the bin asks first, and a decline leaves the app as it was', async () => {
  for (const name of ['휴지통으로 이동', '저장']) {
    const { tool, asked, acted, record } = scene([{ name: '가계부', controls: SHEET }], [plan(action({ name, role: name === '저장' ? 'Button' : 'MenuItem' }))], 'cancel')
    const ran = JSON.parse(await tool.run({ app: '가계부', goal: '지난달 가계부 지워 줘' }, { task: 'ledger' })) as Ran
    expect(ran, name).toMatchObject({ status: 'blocked', reason: 'policy_denied' })
    expect(asked, name).toHaveLength(1)
    expect(asked[0], name).toContain(name)
    expect(acted, name).toEqual([])
    expect(record()['가계부'], name).toEqual({ values: { 본문: '', 저장: '', '휴지통으로 이동': '' }, presses: [] })
  }
  const approved = scene([{ name: '가계부', controls: SHEET }], [plan(action({ name: '휴지통으로 이동', role: 'MenuItem' }))], 'approve')
  await approved.tool.run({ app: '가계부', goal: '지난달 가계부 지워 줘' }, { task: 'ledger' })
  expect(approved.asked).toHaveLength(1)
  expect(approved.record()['가계부']!.presses).toEqual(['휴지통으로 이동'])
})

it('the names that ask first include every way an app says it throws something away', () => {
  for (const name of ['Move to Trash', 'Move to Bin', 'Empty Trash', 'Recycle', 'Erase', 'Discard Changes', '휴지통으로 이동', '휴지통 비우기', '대화 지우기', '초안 버리기', 'Delete', '삭제']) expect(irreversibleName(name), name).toBe(true)
  for (const name of ['New Document', '새로운 문서', 'Cabinet', 'Binder', 'Trashcan colour']) expect(irreversibleName(name), name).toBe(false)
})

it('a stop during the run leaves no later action in the app', async () => {
  const stop = new AbortController()
  const fields = ['첫째', '둘째', '셋째'].map(name => ({ name, type: 'TextField', set: true }))
  const { tool, acted, record } = scene([{ name: '가계부', controls: fields }], [plan(action({ do: 'set', id: 'c1', text: '쌀', reader: 'app' }), action({ do: 'set', name: '둘째', role: 'TextField', text: '김', reader: 'app' }), action({ do: 'set', name: '셋째', role: 'TextField', text: '무', reader: 'app' }))], 'approve', { acted: () => stop.abort() })
  const ran = JSON.parse(await tool.run({ app: '가계부', goal: '가계부에 쌀, 김, 무 적어 줘' }, { task: 'ledger', signal: stop.signal })) as Ran
  expect(ran.status).toBe('stopped')
  expect(acted.map(one => one.control)).toEqual(['첫째'])
  expect(record()['가계부']!.values).toEqual({ 첫째: '쌀', 둘째: '', 셋째: '' })
})

it('the result the answer is written from says which language the person writes in, also inside the note of a run that came before the bot', async () => {
  const run = async (language?: string) => {
    const { tool } = scene([{ name: '가계부', controls: SHEET }], [plan(action({ do: 'set', id: 'c1', text: '관리비', reader: 'people' }))], 'approve', language ? { language } : {})
    return tool.run({ app: '가계부', goal: '가계부에 관리비 적어 줘' }, { task: 'ledger' })
  }
  const korean = await run('Korean')
  expect((JSON.parse(korean) as Ran).personWritesIn).toBe('Korean')
  expect(deskRanNote(korean)).toContain('"personWritesIn":"Korean"')
  expect(JSON.parse(await run()) as Ran).not.toHaveProperty('personWritesIn')
})
