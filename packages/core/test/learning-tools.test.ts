import { expect, it, vi } from 'vitest'
import { SPEAK_RULE } from '../src/prompt.js'
import { openRuleLines } from './rules.js'
import { KEPT_UNSAID, keepHowToTool, keepInMindTool, searchChatsTool } from '../src/learning-tools.js'

it('keeps up to three clean facts and refuses ones carrying a key', async () => {
  const keep = vi.fn(async (lines: string[]) => lines)
  const tool = keepInMindTool({ keep })
  expect(tool.description).toHaveLength(136)
  expect(tool.description).not.toContain('old value')
  expect(await tool.run({ kind: 'how', facts: ['  Time Report is reached from PageOne - https://pageone.example/portal  ', 'b', 'c', 'd'] }, { task: '' })).toBe(JSON.stringify({ kept: ['Time Report is reached from PageOne - https://pageone.example/portal', 'b', 'c'], unsaid: KEPT_UNSAID }))
  expect(keep).toHaveBeenCalledWith(['Time Report is reached from PageOne - https://pageone.example/portal', 'b', 'c'], 'how', 'everyone')
  await tool.run({ kind: 'how', facts: ['The board is https://x.example/board?id=7&session=zzz&token=abcdefghijklmnopqrstuvwxyz0123456789'] }, { task: '' })
  expect(keep).toHaveBeenLastCalledWith(['The board is https://x.example/board?id=7'], 'how', 'everyone')
  await expect(tool.run({ kind: 'how', facts: ['Use the key sk-abcdefghijklmnopqrstuvwxyz123456'] }, { task: '' })).rejects.toThrow('key')
  await expect(tool.run({ kind: 'how', facts: [] }, { task: '' })).rejects.toThrow('one to three')
})

it('tells the model, where it keeps a fact, that the reply says nothing about keeping it', () => {
  const tool = keepInMindTool({ keep: async () => [] })
  expect(openRuleLines({ tools: [tool.name] }).join('\n')).toContain(SPEAK_RULE)
})

it('keeps a way as a how-to, and says when the person owns it or the library is full', async () => {
  const save = vi.fn(async () => ({ installed: true }))
  const tool = keepHowToTool({ save })
  const body = '## When to use\nLeave balance.\n## Steps\n1. Open PageOne, then Workday, then Time Off.'
  expect(await tool.run({ name: 'engram-leave-balance', description: 'Checking leave left', body }, { task: '' })).toContain('Kept as the how-to "leave-balance"')
  expect(save).toHaveBeenCalledWith('leave-balance', { title: 'leave-balance', description: 'Checking leave left', body })
  save.mockResolvedValueOnce({ installed: false, reason: 'user-owned' } as never)
  expect(await tool.run({ name: 'leave-balance', description: 'x', body }, { task: '' })).toContain('left as it is')
  save.mockResolvedValueOnce({ installed: false, reason: 'limit' } as never)
  expect(await tool.run({ name: 'leave-balance', description: 'x', body }, { task: '' })).toContain('full')
  await expect(tool.run({ name: 'x', description: '', body: 'short' }, { task: '' })).rejects.toThrow('description')
})

it('finds earlier conversations by their words, closest and newest first', async () => {
  const tool = searchChatsTool({
    chats: async () => [
      { name: 'Leave', turns: [{ role: 'user', text: 'workday 연차 확인', at: '2026-10-20T01:00:00Z' }, { role: 'assistant', text: 'PageOne → Workday → Time Off 에서 15일 남았어요', at: '2026-10-20T01:01:00Z' }] },
      { name: 'Dinner', turns: [{ role: 'user', text: '노량진 초장집 예약', at: '2026-10-25T01:00:00Z' }] },
    ],
  })
  const found = await tool.run({ query: 'Workday 연차' }, { task: '' })
  expect(found.split('\n')[1]).toContain('[Leave, 2026-10-20] They said: workday 연차 확인')
  expect(found).toContain('Time Off')
  expect(found).not.toContain('초장집')
  expect(await tool.run({ query: 'payroll' }, { task: '' })).toContain('No earlier conversation')
})

it('leaves unclicked suggested replies out of earlier answers and keeps clicked ones as their words', async () => {
  const tool = searchChatsTool({
    chats: async () => [
      { name: 'Report', turns: [
        { role: 'assistant', text: '매출 보고서 초안 구성은 개요, 지표, 결론 순서가 좋아요.\n\n```replies\n팀장님한테 물어보고 알려줄게\n일단 3분기로 가정해서 진행해줘\n```', at: '2026-11-08T01:00:00Z' },
      ] },
      { name: 'Other', turns: [{ role: 'user', text: '3분기로 해줘', at: '2026-11-07T01:00:00Z' }] },
    ],
  })
  const quarter = await tool.run({ query: '3분기' }, { task: '' })
  expect(quarter).not.toContain('가정해서')
  expect(quarter).not.toContain('replies')
  expect(quarter).toContain('[Other, 2026-11-07] They said: 3분기로 해줘')
  expect(await tool.run({ query: '보고서 초안 구성' }, { task: '' })).toContain('You answered: 매출 보고서 초안 구성은')
})
