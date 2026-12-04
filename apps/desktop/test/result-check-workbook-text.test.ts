import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { artifactHref, priorOutputs, saveArtifact, workbookTool } from 'core'

vi.mock('electron', () => ({ app: { getPath: () => '' }, dialog: {}, ipcMain: { handle: () => {}, removeHandler: () => {} }, shell: {}, nativeImage: {} }))

let root: string
beforeEach(async () => { await mkdir(resolve('tmp'), { recursive: true }); root = await mkdtemp(resolve('tmp/result-check-workbook-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('links a name with parentheses so its own conversation can find it again', async () => {
  const saved = await saveArtifact(join(root, 'artifacts'), '인계(2026.10.11.).csv', Buffer.from('a,b\n1,2\n'))
  expect(saved.markdownLink).toContain(`engram-artifact:${artifactHref(saved.artifact)})`)
  expect(saved.markdownLink).not.toMatch(/engram-artifact:[^)]*\(/)
  expect(await priorOutputs(join(root, 'artifacts'), [{ role: 'assistant', text: `Done: ${saved.markdownLink}` }])).toEqual([{ name: '인계(2026.10.11.).csv', path: saved.path }])
})

it('a workbook build hands the lead its own read-back of every sheet it stored', async () => {
  const built = JSON.parse(await workbookTool(join(root, 'artifacts')).run({ name: 'handoff.xlsx', sheets: [{ sheet: 'A', rows: [['품목', '수량'], ['볼트', 12]] }, { sheet: 'B', rows: [['품목', '수량'], ['너트', 30]] }] }, { task: '인계 엑셀 만들어줘' })) as { sheets: { sheet: string }[]; verification: string }
  expect(built.sheets.map(one => one.sheet)).toEqual(['A', 'B'])
  expect(built.verification).toContain('File bytes and serialized cell values/formulas verified')
})
