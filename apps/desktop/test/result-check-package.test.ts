import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Document, Header, Packer, Paragraph } from 'docx'
import PptxGenJS from 'pptxgenjs'
import { fileWorkTools, type TurnStep } from 'core'

let root: string
beforeEach(async () => { await mkdir('tmp', { recursive: true }); root = await mkdtemp(resolve('tmp/result-check-package-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function documentBytes(extension: string): Promise<Buffer> {
  const text = 'Draft proposal ' + 'Supporting text. '.repeat(1700)
  if (extension === 'docx') return Packer.toBuffer(new Document({ sections: [{
    headers: { default: new Header({ children: [new Paragraph('Review before sending.')] }) },
    children: [new Paragraph(text)],
  }] }))
  const slides = new PptxGenJS()
  slides.addSlide().addText(text, { x: 1, y: 1, w: 8, h: 4 }).addNotes('Review before sending.')
  return Buffer.from(await slides.write({ outputType: 'nodebuffer' }) as Buffer)
}

it.each(['docx', 'pptx'])('a %s copy edited from full content-part reads returns its own read-back to the lead, and the source stays untouched', async extension => {
  const source = join(root, `source.${extension}`), directory = join(root, 'outputs')
  const bytes = await documentBytes(extension)
  await writeFile(source, bytes)
  const tools = fileWorkTools({ directory, approveRead: async path => path === source || path.startsWith(directory + '/') || path.startsWith(directory + '\\') })
  const call = async (tool: string, args: Record<string, unknown>): Promise<TurnStep> => ({
    tool, args, observation: await tools.find(candidate => candidate.name === tool)!.run(args, { task: 'Revise the separate document copy.' }),
  })
  const manifest = await call('file_read_package', { path: source })
  const contentParts = JSON.parse(manifest.observation).textParts as string[]
  expect(contentParts.length).toBeGreaterThanOrEqual(2)
  expect(contentParts.every(part => !/docProps|styles|theme|\.rels$/.test(part))).toBe(true)
  const main = extension === 'docx' ? 'word/document.xml' : 'ppt/slides/slide1.xml'
  const first = JSON.parse((await call('file_read_package', { path: source, part: main })).observation)
  expect(first.truncated).toBe(true)
  expect(first.characters).toBeGreaterThan(first.xml.length)
  const made = await call('file_edit_package', { sourcePath: source, expectedSha256: first.sha256, name: `revised.${extension}`,
    edits: [{ part: main, expectedSha256: first.partSha256, before: 'Draft proposal', after: 'Final proposal' }] })
  const receipt = JSON.parse(made.observation)
  expect(receipt.verification).toContain('All stored parts read back: edited XML matches, every other part is byte-identical.')
  await expect(call('file_edit_package', { sourcePath: source, expectedSha256: 'b'.repeat(64), name: `again.${extension}`,
    edits: [{ part: main, expectedSha256: first.partSha256, before: 'Draft proposal', after: 'Final proposal' }] })).rejects.toThrow('No output was written.')
  expect(await readFile(source)).toEqual(bytes)
})

it('a deck changed by slide number returns its own read-back, and its outline shows the new title', async () => {
  const source = join(root, 'deck.pptx'), directory = join(root, 'outputs')
  const slides = new PptxGenJS()
  slides.addSlide().addText('3분기 실적 보고', { x: 1, y: 1, w: 8, h: 1 }).addText('매출: 수치 입력', { x: 1, y: 2, w: 8, h: 1 })
    .addChart('bar', [{ name: '매출', labels: ['7월', '8월'], values: [2447, 3402] }], { x: 1, y: 3, w: 4, h: 2 }).addNotes('발표 전 확인')
  await writeFile(source, Buffer.from(await slides.write({ outputType: 'nodebuffer' }) as Buffer))
  const tools = fileWorkTools({ directory, approveRead: async () => true })
  const call = async (tool: string, args: Record<string, unknown>): Promise<TurnStep> => ({
    tool, args, observation: await tools.find(candidate => candidate.name === tool)!.run(args, { task: '1번 슬라이드 제목 바꿔줘' }),
  })
  const before = await call('file_read_package', { path: source, outline: true })
  const read = JSON.parse(before.observation)
  expect(read.completeReadback).toBe(true)
  expect(read.slides[0].title).toBe('3분기 실적 보고')
  expect(JSON.stringify(read.otherTexts)).toContain('발표 전 확인')
  expect(JSON.stringify(read.otherTexts)).toContain('"7월","8월"')
  expect(JSON.stringify(read.otherTexts)).toContain('3402')
  expect(before.observation).not.toContain('<a:')
  const made = await call('file_edit_package', { sourcePath: source, expectedSha256: read.sha256, name: 'deck.pptx', edits: [{ slide: 1, with: '3분기 실적 요약' }] })
  expect(JSON.parse(made.observation).verification).toContain('All stored parts read back')
  const after = await call('file_read_package', { path: JSON.parse(made.observation).path, outline: true })
  expect(JSON.parse(after.observation).slides[0].title).toBe('3분기 실적 요약')
})
