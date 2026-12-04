import { mkdir, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { guideNote, initVault, NoteStore, readNote, writeNote, type Engine, type EngineJobInput } from 'core'

vi.mock('../src/main/engine-health.js', () => ({ broadcast: () => undefined }))
vi.mock('../src/main/flog.js', () => ({ flog: () => undefined }))
import { learnFromAnswer, workGuide } from '../src/main/work-guide-learn.js'

const rules = (line: string) => JSON.stringify({ sections: [{ heading: 'Rules', lines: [line] }] })

async function vault(reply: (job: EngineJobInput, count: number) => string) {
  await mkdir(resolve('tmp'), { recursive: true })
  const paths = await initVault(join(await mkdtemp(resolve('tmp/guide-learn-')), 'vault'), { git: false })
  const jobs: EngineJobInput[] = []
  const engine = { id: 'mock', async *run(job: EngineJobInput) { jobs.push(job); yield { type: 'result', text: reply(job, jobs.length) } } } as unknown as Engine
  const ctx = { paths, engines: [engine], store: await NoteStore.open(paths) } as unknown as Parameters<typeof learnFromAnswer>[0]
  return { ctx, paths, jobs }
}

it('writes a guide from an answer the person gave, and later turns read it', async () => {
  const v = await vault(() => rules('Invoices over a limit go to finance first'))
  expect(await workGuide(v.paths)).toBe('')
  expect(await learnFromAnswer(v.ctx, 'Where should large invoices go?', 'Finance checks them first')).toBe(true)
  expect(v.jobs).toHaveLength(1)
  expect(v.jobs[0]).not.toHaveProperty('disallowTools')
  expect(await workGuide(v.paths)).toContain('Invoices over a limit go to finance first')
})

it('keeps the edit time of a guide it updates, and never touches one the person retired', async () => {
  const v = await vault(() => rules('Drafts stay private until reviewed'))
  const note = guideNote('## Rules\n- earlier line', new Date('2026-09-15T00:00:00Z'))
  await writeNote(v.paths, note)
  expect(await learnFromAnswer(v.ctx, 'Who sees drafts?', 'Only me until I review')).toBe(true)
  expect((await readNote(v.paths, 'n-work-guide')).front.updated).toBe(note.front.updated)
  note.front.status = 'superseded'
  await writeNote(v.paths, note)
  expect(await learnFromAnswer(v.ctx, 'Who sees drafts?', 'Everyone on the project')).toBe(false)
  expect(v.jobs).toHaveLength(1)
  expect(await workGuide(v.paths)).toBe('')
})

it('queues answers that arrive together, so the second update starts from the first', async () => {
  const v = await vault((_job, count) => rules(count === 1 ? 'Rule from the first answer' : 'Rules from both answers'))
  const both = await Promise.all([
    learnFromAnswer(v.ctx, 'Which time zone?', 'Seoul time'),
    learnFromAnswer(v.ctx, 'Which currency?', 'Won'),
  ])
  expect(both).toEqual([true, true])
  expect(v.jobs).toHaveLength(2)
  expect(v.jobs[1]!.prompt).toContain('Rule from the first answer')
  expect(await workGuide(v.paths)).toContain('Rules from both answers')
})

it('learns nothing from a question the person told it to ask now, and still learns from other asks', async () => {
  const v = await vault(() => rules('Meeting notes use bullet points'))
  const told = await Promise.all([
    learnFromAnswer(v.ctx, 'Which city do you like?', 'Busan', 'Ask me which city I like before you plan the trip.'),
    learnFromAnswer(v.ctx, 'Pick a size', 'Medium', 'Before ordering, let me choose the size.'),
    learnFromAnswer(v.ctx, 'Which day?', 'Friday', '어느 요일이 좋은지 나한테 물어보고 일정 잡아줘'),
  ])
  expect(told).toEqual([false, false, false])
  expect(v.jobs).toHaveLength(0)
  const learned = await Promise.all([
    learnFromAnswer(v.ctx, 'How should notes look?', 'Bullet points', 'Tidy the meeting notes, and ask me about the layout later.'),
    learnFromAnswer(v.ctx, 'Which folder?', 'Shared', '회의록 정리해서 공유 폴더에 둬'),
  ])
  expect(learned).toEqual([true, true])
  expect(v.jobs).toHaveLength(2)
})
