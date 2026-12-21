import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { followSettings } from '../src/renderer/src/i18n.js'
import { linkedFiles } from '../src/renderer/src/markdown.js'
import { AnswerFiles } from '../src/renderer/src/components/AnswerFiles.js'
import { ChatFiles, fileInfo, newerVersion } from '../src/renderer/src/lib/docTabs.js'
import { toMessage } from '../src/renderer/src/lib/botThreads.js'

const link = (id: string) => `[file](engram-artifact:${encodeURIComponent(id)})`
const V1 = '11111111-1111-1111-1111-111111111111-지출.xlsx', V2 = '22222222-2222-2222-2222-222222222222-지출.xlsx'
const OTHER = '44444444-4444-4444-4444-444444444444-덱.pptx'
const language = (uiLanguage: string) => followSettings({ onEvent: () => () => undefined, settingsGet: async () => ({ uiLanguage }) } as never)
const cards = () => renderToStaticMarkup(createElement(AnswerFiles, { files: [{ id: V2, name: '지출.xlsx' }] }))

afterEach(() => { vi.unstubAllGlobals() })

it('points a file only to a later version this chat linked, and to the newest one', () => {
  const A = '11111111-1111-1111-1111-111111111111-plan.md', B = '22222222-2222-2222-2222-222222222222-plan.md', C = '33333333-3333-3333-3333-333333333333-plan.md'
  const chat = linkedFiles([{ role: 'user', text: 'Task A' }, { role: 'assistant', text: link(A) }, { role: 'user', text: 'Separate Task B, use same filename' }, { role: 'assistant', text: link(B) }, { role: 'user', text: link(OTHER) }])
  expect(chat).toBe(`${A}\n${B}`)
  const linked = [A, B, C], earlier = new Map([[B, [A]], [C, [B, A]]])
  expect(newerVersion(A, [A, B], () => undefined)).toBeUndefined()
  expect(newerVersion(A, [A, B], id => earlier.get(id))).toBe(B)
  expect(newerVersion(A, linked, id => earlier.get(id))).toBe(C)
  expect(newerVersion(B, linked, id => earlier.get(id))).toBe(C)
  expect(newerVersion(C, linked, id => earlier.get(id))).toBeUndefined()
  expect(newerVersion(B, [B, A], id => earlier.get(id))).toBeUndefined()
})

it('an older file card says the file changed further down, and the newest card does not', async () => {
  vi.stubGlobal('navigator', { platform: 'MacIntel', language: 'ko-KR' })
  vi.stubGlobal('window', { engramOutputs: { info: async (id: string) => ({ size: 2048, previous: id === V2 ? [V1] : [] }) } })
  await language('ko')
  await Promise.all([fileInfo(V1), fileInfo(V2)])
  const chat = linkedFiles([{ role: 'assistant', text: link(V1) }, { role: 'user', text: '합계 줄 하나 더 넣어 줘' }, { role: 'assistant', text: link(V2) }])
  const draw = (id: string) => renderToStaticMarkup(createElement(ChatFiles.Provider, { value: chat }, createElement(AnswerFiles, { files: [{ id, name: '지출.xlsx' }] })))
  expect(draw(V1)).toMatch(/class="answer-file-newer" data-testid="answer-file-newer" aria-label="아래에서 바뀌었어요: 지출.xlsx">아래에서 바뀌었어요<\/button>/)
  expect(draw(V2)).not.toContain('answer-file-newer')
})

it('a stored turn keeps its file cards when the room loads from disk', () => {
  const stored = toMessage({ role: 'assistant', text: '표 정리해 뒀어요.', files: [{ name: '지출.xlsx', href: encodeURIComponent(V1) }] })
  expect(linkedFiles([stored])).toBe(V1)
})

it.each([['ko', 'MacIntel', 'Finder에서 보기'], ['ko', 'Win32', '탐색기에서 보기'], ['en', 'MacIntel', 'Show in Finder'], ['en', 'Win32', 'Show in Explorer']])('names the reveal button in the app language (%s, %s)', async (lang, platform, words) => {
  vi.stubGlobal('navigator', { platform, language: 'en-US' })
  await language(lang)
  expect(cards()).toContain(`aria-label="${words}: 지출.xlsx" title="${words}"`)
})
