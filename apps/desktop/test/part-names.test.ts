import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, retryPart: async () => undefined } }))
import { continuationPrompt, jobBoard, jobParts, type DelegatedTask, type TeamMember } from 'core'
import { JobCard } from '../src/renderer/src/components/JobCard.js'
import { cardRows } from '../src/renderer/src/lib/sentTurn.js'
import { tIn } from '../src/renderer/src/i18n.js'
import { roomJobs } from '../src/main/room-jobs.js'
import { helperIn } from '../src/main/task-closing.js'

const AT = '2026-12-25T03:00:00.000Z'
const part = (id: string, more: Partial<TeamMember>): TeamMember => ({ id, parentId: null, depth: 1, role: 'helper', brief: `${id}의 일`, background: true, lookup: true, state: 'done', result: `${id}가 찾은 것`, sessionKey: `s-${id}`, hiredAt: AT, finishedAt: AT, ...more })
const named = (id: string, name: string, more: Partial<TeamMember> = {}): TeamMember => part(id, { role: name, botId: `b-${name}`, peer: { inbox: `peer:j1:${id}` }, sessionKey: '', ...more })

function job(labels: readonly (string | undefined)[]): DelegatedTask {
  const [first, second, third, fourth] = labels.map(label => label === undefined ? {} : { title: label })
  const members = [named('m1', '달래', { ...first, then: { botId: 'b-냉이', who: '냉이', brief: '받은 것으로 안내문 쓰기' } }), part('m2', { ...second }), part('m3', { ...third, state: 'working', result: undefined, finishedAt: undefined }), named('m4', '냉이', { ...fourth, givenBy: { task: 'j1', part: 'm1', botId: 'b-달래' } })]
  return { id: 'j1', goal: '동네 겨울 행사 알아봐줘', botId: 'b-lead', state: 'waiting', turns: 1, createdAt: AT, updatedAt: AT, approvals: [], log: [], team: { members, hires: 2, maxHires: 6, maxDepth: 2, big: false } }
}

function drawn(task: DelegatedTask, lang: 'ko' | 'en'): Map<string, string> {
  const rows = cardRows(roomJobs([task], 'b-lead').jobs[0]).map(row => ({ ...row, state: 'failed' as const, cause: 'other' }))
  const html = renderToStaticMarkup(createElement(JobCard, { job: task.id, rows, lang, bots: [], arrived: false }))
  const shown = new Map<string, string>()
  for (const [, id, depth, body] of html.matchAll(/<li class="job-row" data-testid="job-row" data-part="([^"]*)" data-state="[^"]*" data-depth="(\d)"[^>]*>(.*?)<\/li>/g)) {
    const name = /class="job-name">([^<]*)</.exec(body!)![1]!, covers = /class="job-covers">([^<]*)</.exec(body!)?.[1]
    const who = depth === '0' ? name : name.slice(tIn(lang, 'sent.passed', { name: '' }).length)
    shown.set(id!, covers ? `${who} (${covers})` : who)
  }
  return shown
}

const LABELS: (string | undefined)[][] = [
  ['눈꽃 축제 일정', '썰매장 요금', '주차 안내', '안내문'],
  ['Winter market dates', 'Sled hill prices', 'Parking', 'Notice'],
  ['빙어 낚시 (입장료)', undefined, '셔틀버스 시간표', undefined],
  [undefined, '군고구마 파는 곳', undefined, '한 줄 요약'],
]

describe('a part has one name and one label everywhere', () => {
  it.each(LABELS.flatMap(labels => (['ko', 'en'] as const).map(lang => [lang, labels] as const)))('in a %s room with labels %j, the result step is given each part under the very words its card row shows', (lang, labels) => {
    const task = job(labels), card = drawn(task, lang), parts = jobParts(task)
    expect([...card.keys()].sort()).toEqual(parts.map(m => m.id).sort())
    expect(card.get('m2')).toMatch(lang === 'ko' ? /^도우미 1/ : /^Helper 1/)
    expect(card.get('m3')).toMatch(lang === 'ko' ? /^도우미 2/ : /^Helper 2/)
    const prompt = continuationPrompt(task, 'report', '', helperIn(lang === 'ko' ? 'Korean' : 'English'))
    const heads = prompt.split('\n').filter(line => line.startsWith('- ')).map(line => line.slice(2, line.lastIndexOf(' [', line.indexOf(']:') < 0 ? line.length : line.indexOf(']:'))))
    expect(heads).toEqual(parts.map(m => card.get(m.id)))
    expect(prompt).toContain(`Still running: ${card.get('m3')}.`)
  })

  it('the board a part starts from names the other parts by the same name and label, with a helper as its number', () => {
    const task = job(LABELS[0]!)
    expect(jobBoard(task, 'm4').split('\n').slice(2)).toEqual(['- 달래 (눈꽃 축제 일정) [done]', '- helper 1 (썰매장 요금) [done]: m2가 찾은 것', '- helper 2 (주차 안내) [still working]'])
  })
})
