import './helpers/as-mac.js'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentTool } from 'core'
import { commandsFor, openWorld } from '../src/main/answer.js'
import { desktopAgentTools } from '../src/main/desktop-agent.js'
import { desktopOptIn } from '../src/main/desktop-opt-in.js'
import { fitMachine } from '../src/main/runner.js'
import { scriptedDesk, scriptedOffice } from '../src/main/scripted-desk.js'
import { recorder } from './app-jobs.js'

const KILN = { name: '장부', controls: [{ name: '가마 온도', type: 'TextField', set: true }, { name: '삭제', type: 'Button', press: true }, { name: '보내기', type: 'Button', press: true }] }
const snapshotOf = (read: string) => /snapshot ([0-9a-z]{32})/.exec(read)![1]!

function menu(asked: string[], answer: 'approve' | 'cancel', enabled = true) {
  const machine = scriptedDesk([KILN])
  const tools = desktopOptIn(desktopAgentTools('bot-pottery', machine.desk), { enabled: async () => enabled, enable: async () => undefined, ask: async what => { asked.push(what.words); return answer } }, machine.desk)
  const tool = (name: string): AgentTool => tools.find(one => one.name === name)!
  return { tool, record: machine.record }
}

it('a set lands on a field of the scripted app and reads back, with no card', async () => {
  const asked: string[] = []
  const { tool, record } = menu(asked, 'cancel')
  const snapshot = snapshotOf(await tool('app_read').run({ app: '장부' }, { task: '가마 온도 1230도로 적어줘' }))
  const set = JSON.parse(await tool('app_set').run({ app: '장부', snapshot, control: 'c1', text: '1230도', reader: 'app' }, { task: '가마 온도 1230도로 적어줘' })) as { landed: boolean; valueNow: string }
  expect(set).toMatchObject({ landed: true, valueNow: '1230도' })
  expect(record()['장부']).toEqual({ values: { '가마 온도': '1230도', 삭제: '', 보내기: '' }, presses: [] })
  expect(asked).toEqual([])
})

it('a press on a control that cannot be taken back shows one card and is not pressed when the card is declined', async () => {
  const asked: string[] = []
  const { tool, record } = menu(asked, 'cancel')
  const snapshot = snapshotOf(await tool('app_read').run({ app: '장부' }, { task: '3월 가마일지 줄 지워줘' }))
  const pressed = JSON.parse(await tool('app_press').run({ app: '장부', snapshot, control: 'c2' }, { task: '3월 가마일지 줄 지워줘' })) as { error?: string }
  expect(pressed.error).toBe('policy_denied')
  expect(asked).toHaveLength(1)
  expect(record()['장부']!.presses).toEqual([])
})

it('the same press goes through once the card is approved', async () => {
  const asked: string[] = []
  const { tool, record } = menu(asked, 'approve')
  const snapshot = snapshotOf(await tool('app_read').run({ app: '장부' }, { task: '3월 가마일지 줄 지워줘' }))
  await tool('app_press').run({ app: '장부', snapshot, control: 'c2' }, { task: '3월 가마일지 줄 지워줘' })
  expect(asked).toHaveLength(1)
  expect(record()['장부']!.presses).toEqual(['삭제'])
})

it('text set for people and then a press on send is left for the person: no card and no press', async () => {
  const asked: string[] = []
  const { tool, record } = menu(asked, 'approve')
  const snapshot = snapshotOf(await tool('app_read').run({ app: '장부' }, { task: '누리한테 가마 꺼도 된다고 전해줘' }))
  await tool('app_set').run({ app: '장부', snapshot, control: 'c1', text: '가마 꺼도 돼요', reader: 'people' }, { task: '누리한테 가마 꺼도 된다고 전해줘' })
  const again = snapshotOf(await tool('app_read').run({ app: '장부' }, { task: '누리한테 가마 꺼도 된다고 전해줘' }))
  const left = JSON.parse(await tool('app_press').run({ app: '장부', snapshot: again, control: 'c3' }, { task: '누리한테 가마 꺼도 된다고 전해줘' })) as Record<string, unknown>
  expect(left).toMatchObject({ pressed: false, delivery: 'not_delivered' })
  expect(asked).toEqual([])
  expect(record()['장부']).toEqual({ values: { '가마 온도': '가마 꺼도 돼요', 삭제: '', 보내기: '' }, presses: [] })
})

it('with computer use off the first app call asks once, and a no keeps every later call from asking again', async () => {
  const asked: string[] = []
  const { tool } = menu(asked, 'cancel', false)
  await expect(tool('app_read').run({ app: '장부' }, { task: '장부 봐줘' })).rejects.toThrow('not approved')
  await expect(tool('list_apps').run({}, { task: '장부 봐줘' })).rejects.toThrow()
  expect(asked).toHaveLength(1)
})

it('the pixel path and the volume answer that they are not here, and the scripted spreadsheet reads its cells', async () => {
  const { tool } = menu([], 'cancel')
  await expect(tool('system_volume').run({ action: 'get' }, { task: '소리 줄여줘' })).rejects.toThrow()
  const office = scriptedOffice({ excel: { workbook: '가마일지.xlsx', sheet: '3월', cells: [['날짜', '온도'], ['3/2', 1230], ['3/9', 1250]] } })
  expect(await office.run('bot-pottery', 'excel.read', { workbook: '가마일지.xlsx', sheet: '3월', range: 'B2:B3' })).toMatchObject({ values: [[1230], [1250]] })
  await expect(office.run('bot-pottery', 'outlook.mail', {})).rejects.toThrow('not available here')
})

it('the runner answers each card with the case\'s choice, records its words, and declines when the case names none', async () => {
  const root = await realpath(await mkdtemp(resolve('tmp/scripted-card-')))
  for (const [choice, expected] of [['approve', 'approve'], [undefined, 'cancel']] as const) {
    const dir = join(root, String(choice))
    await mkdir(dir, { recursive: true })
    const world = await openWorld(dir, recorder('claude', []))
    const cards: string[] = []
    await fitMachine(world, dir, choice ? { cards: choice } : {}, cards, () => undefined)
    expect(await world.machine!.ask({ words: '가마일지 지울까요?', url: 'engram://x' })).toBe(expected)
    expect(cards).toEqual(['가마일지 지울까요?'])
    expect(world.machine!.home.every(folder => folder.startsWith(dir))).toBe(true)
  }
})

it('in the runner, as in the app, the lead\'s commands get their policy with the person\'s home folders, and a teammate part gets no commands at all', async () => {
  const root = await realpath(await mkdtemp(resolve('tmp/scripted-member-')))
  const world = await openWorld(root, recorder('claude', []))
  await fitMachine(world, root, {}, [], () => undefined)
  const lead = await commandsFor(world, `bot-${world.botId}`, '가마일지 정리해줘')
  expect(lead!.readRoots).toEqual(expect.arrayContaining(world.machine!.home))
  expect(readFileSync(new URL('../src/main/team-runner.ts', import.meta.url), 'utf8')).not.toMatch(/nativeFor|native: /)
  expect(readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')).not.toContain('nativeFor')
  expect(await commandsFor({ ...world, machine: undefined }, `bot-${world.botId}`, '가마일지 정리해줘')).toBeUndefined()
})

it('asking for an app that is not open, or reading with none named, answers with the apps that are open', async () => {
  const { tool } = menu([], 'cancel')
  await expect(tool('open_app').run({ app: '가마관리' }, { task: '가마관리 열어줘' })).rejects.toThrow('Open windows: 장부.')
  await expect(tool('app_read').run({ app: 'Kiln Log' }, { task: '가마 기록 봐줘' })).rejects.toThrow('Open windows: 장부.')
  await expect(tool('read_desktop').run({}, { task: '지금 화면 봐줘' })).rejects.toThrow('Name the app to observe. Open windows: 장부.')
})
