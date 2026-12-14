import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { within } from '../../../apps/desktop/test/helpers/fake-clock.js'
import { createCard } from '../src/cards.js'
import { MockEngine } from '../src/engine/mock.js'
import { buildJ8, newCardsForBrief, VIEW_LINES } from '../src/jobs/librarian.js'
import { JOB_SCHEMAS } from '../src/jobs/schemas.js'
import { JOB_TEXT } from '../src/jobs/prompts.js'
import { sweep } from '../src/jobs/sweep.js'
import { createNote } from '../src/notes.js'
import { initVault } from '../src/vault.js'
import type { VaultPaths } from '../src/vault.js'
import { asDigest, asBrief, asNote, tmpVaultRoot } from './helpers.js'
import { inside } from './outside-text.js'

const otherJobs = {
  J1: asNote('{"type":"note","decay":"slow","body":"# 메모\\n\\n내용."}'),
  J2: '{"links":[]}',
  J3: '{"cards":[]}',
  J4: '{"cards":[]}',
  J5: '{"cards":[]}',
  J6: '{"estimates":[]}',
  J7: '{"cards":[],"aliases":[]}',
  J10: asDigest({ accumulated: ['메모 정리.'] }),
} as const

const engine = new MockEngine({ ...otherJobs, J8: asBrief() })

async function briefFiles(paths: VaultPaths): Promise<string[]> {
  return (await readdir(paths.views)).filter((f) => f.startsWith('brief-'))
}

function payloadOf(prompt: string): Record<string, unknown> {
  return JSON.parse(inside(prompt, 'notes to file')!) as Record<string, unknown>
}

describe('sweep skipBrief token diet', () => {
  it('skipBrief:true runs no J8; a following sweep (skipBrief undefined) writes the brief', within(60_000, async () => {
    const paths = await initVault(await tmpVaultRoot('skip-brief'), { git: false })

    await writeFile(join(paths.inbox, 'memo-1.md'), '첫 캡처')
    const first = await sweep(paths, [engine], { skipBrief: true, now: () => new Date('2026-07-05T00:00:00Z') })
    expect(first.executed).toBeGreaterThan(0)
    expect(first.briefWritten).toBe(false)
    expect(await briefFiles(paths)).toEqual([])

    await writeFile(join(paths.inbox, 'memo-2.md'), '둘째 캡처')
    const second = await sweep(paths, [engine], { now: () => new Date('2026-07-06T00:00:00Z') })
    expect(second.executed).toBeGreaterThan(0)
    expect(second.briefWritten).toBe(true)
    expect(await briefFiles(paths)).toEqual(['brief-2026-07-06.md'])
  }))
})

describe('J8 content-only apply', () => {
  it('writes the brief from the fields under the three headings it has always had (no file-writing by the engine)', within(60_000, async () => {
    const paths = await initVault(await tmpVaultRoot('brief-content'), { git: false })
    const fields = { todo: [{ label: '예산 계획', step: '갱신본을 열어 확인하기' }], upcoming: [{ title: '발표 자료', when: '금요일' }], review: [{ title: '가격 정책', why: '두 노트의 금액이 다르다' }] }
    const scripted = new MockEngine({ ...otherJobs, J8: asBrief(fields) })
    await writeFile(join(paths.inbox, 'memo.md'), '캡처')

    const report = await sweep(paths, [scripted], { now: () => new Date('2026-07-06T00:00:00Z') })
    expect(report.briefWritten).toBe(true)
    const body = await readFile(join(paths.views, 'brief-2026-07-06.md'), 'utf8')
    expect(body).toBe('## Today’s briefing\n- **예산 계획** — 갱신본을 열어 확인하기\n\n## Coming up\n- **발표 자료** — 금요일\n\n## To review\n- **가격 정책** — 두 노트의 금액이 다르다\n')
  }))

  it('drops the heading of an empty list, and with every list empty writes the one catalog line it is given', async () => {
    const paths = await initVault(await tmpVaultRoot('brief-fenced'), { git: false })
    const job = (fields: Record<string, unknown>) => buildJ8(paths, '', {}, new Date('2026-07-06T00:00:00Z'), { ...VIEW_LINES, nothing: '오늘은 급한 일이 없어요.' }).apply(asBrief(fields))
    await job({ review: [{ title: '창고 면적', why: '두 실측이 다르다' }] })
    expect(await readFile(join(paths.views, 'brief-2026-07-06.md'), 'utf8')).toBe('## To review\n- **창고 면적** — 두 실측이 다르다\n')
    await job({})
    expect(await readFile(join(paths.views, 'brief-2026-07-06.md'), 'utf8')).toBe('오늘은 급한 일이 없어요.\n')
  })

  it('treats a disabled-tool apology as a failed job — no brief file, no garbage', within(60_000, async () => {
    const paths = await initVault(await tmpVaultRoot('brief-refusal'), { git: false })
    const scripted = new MockEngine({ ...otherJobs, J8: JSON.stringify({ written: false, start: '', todo: [], upcoming: [], review: [] }) })
    await writeFile(join(paths.inbox, 'memo.md'), '캡처')

    const report = await sweep(paths, [scripted], { now: () => new Date('2026-07-06T00:00:00Z') })
    expect(report.executed).toBeGreaterThan(0)
    expect(report.briefWritten).toBe(false)
    expect(report.failed.some((f) => f.kind === 'J8')).toBe(true)
    expect(await briefFiles(paths)).toEqual([])
  }))

  it('a reply that is not JSON fails the job and writes no file', within(60_000, async () => {
    const paths = await initVault(await tmpVaultRoot('brief-not-json'), { git: false })
    const scripted = new MockEngine({ ...otherJobs, J8: '# 오늘의 브리핑\n\n- 가마 예약 회신' })
    await writeFile(join(paths.inbox, 'memo.md'), '캡처')
    const report = await sweep(paths, [scripted], { now: () => new Date('2026-07-06T00:00:00Z') })
    expect(report.briefWritten).toBe(false)
    expect(report.failed.some((f) => f.kind === 'J8')).toBe(true)
    expect(await briefFiles(paths)).toEqual([])
  }))

  it('the brief follows its fields whatever their words, in any language, and a start sentence opens the briefing only with work under it', async () => {
    const paths = await initVault(await tmpVaultRoot('brief-words'), { git: false })
    const job = buildJ8(paths, '', {}, new Date('2026-07-06T00:00:00Z'))
    for (const [label, step] of [['가마 예약', '회신을 먼저 보내기'], ['Kiln booking', 'reply first'], ['窯の予約', '返信する']]) {
      await job.apply(asBrief({ start: 'Begin here.', todo: [{ label, step }] }))
      expect(await readFile(join(paths.views, 'brief-2026-07-06.md'), 'utf8')).toBe(`## Today’s briefing\nBegin here.\n- **${label}** — ${step}\n`)
    }
    await job.apply(asBrief({ start: 'Begin here.', upcoming: [{ title: 'Rent', when: 'Friday' }] }))
    expect(await readFile(join(paths.views, 'brief-2026-07-06.md'), 'utf8')).toBe('## Coming up\n- **Rent** — Friday\n')
    await expect(job.apply(JSON.stringify({ written: true, markdown: '# Brief' }))).rejects.toThrow(/schema/)
    expect(job.jsonSchema).toBe(JOB_SCHEMAS.J8)
  })
})

describe('J8 brief input + format contract', () => {
  it('feeds the sweep-raised cards (with note titles) into the J8 prompt and pins the three-section format', within(60_000, async () => {
    const paths = await initVault(await tmpVaultRoot('brief-input'), { git: false })
    await createNote(paths, { id: 'n-budget', body: '# 예산 계획\n\n초안.' }, new Date('2026-07-01T00:00:00Z'))
    await writeFile(join(paths.inbox, 'memo.md'), '예산 업데이트')

    let j8prompt = ''
    const capture = new MockEngine({
      ...otherJobs,
      J4: '{"cards":[{"cardType":"supersede","targets":["n-budget"],"rationale":"갱신","proposed":"# 예산 계획 v2\\n\\n확정."}]}',
      J8: (prompt: string) => {
        j8prompt = prompt
        return asBrief({ review: [{ title: '예산 계획', why: '갱신본으로 대체 제안됨' }] })
      },
    })
    const report = await sweep(paths, [capture], { now: () => new Date('2026-07-06T00:00:00Z') })
    expect(report.briefWritten).toBe(true)

    expect(j8prompt).toContain('"cards"')
    expect(j8prompt).toContain('"cardType":"supersede"')
    expect(j8prompt).toContain('"title":"예산 계획"')
    expect(j8prompt).toContain(JOB_TEXT.J8)
    for (const heading of ["## Today’s briefing", "## Coming up", "## To review"]) {
      expect(j8prompt).not.toContain(heading)
    }
    expect(await readFile(join(paths.views, 'brief-2026-07-06.md'), 'utf8')).toBe('## To review\n- **예산 계획** — 갱신본으로 대체 제안됨\n')
    expect(JOB_TEXT.J8).not.toContain('사서가 이번에 한 일')
  }))

  it('carries the vault open loops into the J8 input: urgent ones in loops, the rolling week in upcoming', within(60_000, async () => {
    const paths = await initVault(await tmpVaultRoot('brief-loops'), { git: false })
    const at = new Date('2026-07-01T00:00:00Z')
    await createNote(paths, { id: 'n-tax', body: '# 세금 신고\n\n미룸.', open_loop: true, due_at: '2026-07-03' }, at)
    await createNote(paths, { id: 'n-reply', body: '# 계약서 회신\n\n오늘까지.', open_loop: true, due_at: '2026-07-06' }, at)
    await createNote(paths, { id: 'n-deck', body: '# 발표 자료\n\n금요일 발표.', open_loop: true, due_at: '2026-07-10' }, at)
    await createNote(paths, { id: 'n-move', body: '# 이사 알아보기\n\n언젠가.', open_loop: true }, at)
    await createNote(paths, { id: 'n-yearend', body: '# 연말 정산\n\n한참 뒤.', open_loop: true, due_at: '2026-08-30' }, at)
    await createNote(paths, { id: 'n-port', body: '# 서버 포트\n\n8080.' }, at)
    await createNote(paths, { id: 'n-done', body: '# 끝난 일\n\n완료.', open_loop: true, status: 'superseded' }, at)
    await writeFile(join(paths.inbox, 'memo.md'), '캡처')

    let j8prompt = ''
    const capture = new MockEngine({
      ...otherJobs,
      J8: (prompt: string) => {
        j8prompt = prompt
        return asBrief({ todo: [{ label: '세금 신고', step: '사흘 지남' }] })
      },
    })
    await sweep(paths, [capture], { now: () => new Date('2026-07-06T00:00:00Z') })

    const payload = payloadOf(j8prompt)
    const loops = payload['loops'] as { title: string; days?: number }[]
    const upcoming = payload['upcoming'] as { title: string; due_at?: string }[]
    expect(loops.map((l) => l.title)).toEqual(['세금 신고', '계약서 회신', '이사 알아보기'])
    expect(loops.map((l) => l.days)).toEqual([-3, 0, undefined])
    expect(upcoming.map((l) => l.title)).toEqual(['발표 자료'])
    expect(upcoming[0]!.due_at).toBe('2026-07-10')
    const named = [...loops, ...upcoming].map((l) => l.title)
    for (const absent of ['연말 정산', '서버 포트', '끝난 일']) expect(named).not.toContain(absent)
  }))
})

describe('newCardsForBrief', () => {
  it('diffs new cards and resolves each to its target note title, with proposed/id fallbacks', within(60_000, async () => {
    const paths = await initVault(await tmpVaultRoot('brief-cards'), { git: false })
    const at = new Date('2026-07-06T00:00:00Z')
    await createNote(paths, { id: 'n-budget', body: '# 예산 계획\n\n본문.' }, at)
    const titled = await createCard(paths, { cardType: 'stale', targets: ['n-budget'], rationale: '만료', proposed: '' }, at)
    const proposed = await createCard(
      paths,
      { cardType: 'new-note', targets: [], rationale: '제안', proposed: '# 새 아이디어\n본문' },
      at,
    )
    const ghost = await createCard(paths, { cardType: 'stale', targets: ['does-not-exist'], rationale: '유령', proposed: '' }, at)

    const all = await newCardsForBrief(paths, new Set())
    const byId = new Map(all.map((c) => [c.id, c]))
    expect(byId.get(titled.id)?.title).toBe('예산 계획')
    expect(byId.get(proposed.id)?.title).toBe('새 아이디어')
    expect(byId.get(ghost.id)?.title).toBe(ghost.id)

    const excluding = await newCardsForBrief(paths, new Set([titled.id]))
    expect(excluding.some((c) => c.id === titled.id)).toBe(false)
  }))

  it('caps the list at 10 and keeps every surfaced card titled by its target note', within(60_000, async () => {
    const paths = await initVault(await tmpVaultRoot('brief-cap'), { git: false })
    const at = new Date('2026-07-06T00:00:00Z')
    for (let i = 0; i < 14; i++) {
      await createNote(paths, { id: `n-${i}`, body: `# 노트 ${i}\n\n본문.` }, at)
      await createCard(paths, { cardType: 'stale', targets: [`n-${i}`], rationale: `r${i}`, proposed: '' }, at)
    }
    const cards = await newCardsForBrief(paths, new Set())
    expect(cards).toHaveLength(10)
    expect(cards.every((c) => /^노트 \d+$/.test(c.title))).toBe(true)
  }))

  it('folds cards touching the same notes into one issue line (lead = most consequential type)', within(60_000, async () => {
    const paths = await initVault(await tmpVaultRoot('brief-group'), { git: false })
    const at = new Date('2026-07-16T00:00:00Z')
    await createNote(paths, { id: 'n-old', body: '# 외부 API rate limit\n\n분당 60.' }, at)
    await createNote(paths, { id: 'n-new', body: '# rate limit 상향\n\n분당 600.' }, at)
    await createNote(paths, { id: 'n-solo', body: '# 무관한 노트\n\n본문.' }, at)
    await createCard(paths, { cardType: 'supersede', targets: ['n-old'], rationale: 'r', proposed: '# 갱신된 본문\n\n내용.' }, at)
    await createCard(paths, { cardType: 'conflict', targets: ['n-old', 'n-new'], rationale: 'r' }, at)
    await createCard(paths, { cardType: 'merge', targets: ['n-old', 'n-new'], rationale: 'r', proposed: '# 병합\n\n내용.' }, at)
    await createCard(paths, { cardType: 'stale', targets: ['n-old'], rationale: 'r', proposed: '재확인' }, at)
    await createCard(paths, { cardType: 'stale', targets: ['n-solo'], rationale: 'r', proposed: '재확인' }, at)

    const cards = await newCardsForBrief(paths, new Set())
    expect(cards).toHaveLength(2)
    const issue = cards.find((c) => c.title === '외부 API rate limit')
    expect(issue?.cardType).toBe('conflict')
    expect(issue?.related).toBe(3)
    const solo = cards.find((c) => c.title === '무관한 노트')
    expect(solo?.related).toBeUndefined()
  }))
})
