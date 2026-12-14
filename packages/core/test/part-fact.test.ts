import { expect, it } from 'vitest'
import { continuationPrompt, partFact, partView, sentState, type DelegatedTask, type TeamMember } from '../src/index.js'

const part = (more: Partial<TeamMember>): TeamMember => ({ id: 'm1', parentId: null, depth: 1, role: '지민', brief: '동네 빵집 세 곳', botId: 'b2', lookup: true, background: true, state: 'done', sessionKey: 's', hiredAt: '2026-12-14T00:00:00.000Z', ...more })
const items = (texts: string[]) => texts.map(text => ({ text, sources: ['https://bread.example/list'] }))
const job = (m: TeamMember): DelegatedTask => ({ id: 't1', goal: '동네 빵집 세 곳 찾아줘', botId: 'b1', state: 'waiting', turns: 1, createdAt: m.hiredAt, updatedAt: m.hiredAt, approvals: [], log: [], team: { members: [m], hires: 1, maxHires: 6, maxDepth: 2, big: false } })

it('counts five accepted items for a request of three as nothing missing, in the fact, the marker and the result card', () => {
  const m = part({ want: 3, handBack: { status: 'done', items: items(['밀밭', '오븐집', '새벽빵', '둥근빵', '호밀당']) } })
  expect(partFact(m)).toMatchObject({ as: 'found', count: 5, missing: 0, partial: false })
  expect(partView(m)).toBe('done')
  expect(continuationPrompt(job(m), 'report')).not.toContain('missing')
})

it('counts distinct items once and says how many are missing from the same number everywhere', () => {
  const m = part({ want: 3, handBack: { status: 'done', items: items(['밀밭', '밀밭 ', '오븐집']) } })
  expect(partFact(m)).toMatchObject({ as: 'found', count: 2, missing: 1, partial: true })
  expect(partView(m)).toBe('partial')
  expect(continuationPrompt(job(m), 'report')).toContain('1 missing')
})

it('keeps partial apart from missing: a partial hand-back that met the count misses nothing', () => {
  const m = part({ want: 2, handBack: { status: 'partial', items: items(['밀밭', '오븐집']) } })
  expect(partFact(m)).toMatchObject({ as: 'found', count: 2, missing: 0, partial: true })
  expect(continuationPrompt(job(m), 'report')).not.toContain('missing')
})

it('shows a part stopped by the person as stopped, never failed, and a finished one as done after the same stop', () => {
  const stopped = part({ state: 'released', ended: 'stopped' }), kept = part({ id: 'm2', state: 'released', handBack: { status: 'done', items: items(['밀밭']) }, result: '밀밭' })
  expect(partFact(stopped)).toMatchObject({ as: 'ended', reason: 'stopped' })
  expect([partView(stopped), partView(kept)]).toEqual(['stopped', 'done'])
  expect(sentState([partView(stopped), partView(kept)])).toBe('stopped')
})
