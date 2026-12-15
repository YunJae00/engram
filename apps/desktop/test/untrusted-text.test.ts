import { readdirSync, readFileSync } from 'node:fs'
import { repoPath } from '../../../scripts/repo-path.mjs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { rowsOf } from './helpers/room-rows.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomsList: async () => ({ people: [], chats: [] }), botsList: async () => [], botTranscript: async () => [], roomTurns: async () => [], tasksList: async () => [], chatActive: async () => [] } }))
vi.mock('../src/renderer/src/components/usePreviewFrames.js', () => ({ usePreviewFrames: () => [], usePageShown: () => null }))
vi.mock('../src/renderer/src/lib/useCompactBrowser.js', () => ({ useCompactBrowser: () => ({ compact: false }) }))
vi.mock('../src/renderer/src/components/ThreadAsks.js', () => ({ ThreadAsks: () => null }))
vi.mock('../src/renderer/src/state-slices.js', () => ({ useBotState: () => ({ pressAsks: [], routineSubmit: null }) }))
vi.mock('../src/renderer/src/components/PermissionCard.js', () => ({ PermissionCard: () => null }))
vi.mock('../src/renderer/src/components/TaskApprovals.js', () => ({ TaskApprovals: () => null }))
vi.mock('../src/renderer/src/components/BotComposer.js', () => ({ BotComposer: () => null }))
vi.mock('../src/renderer/src/components/WebPane.js', () => ({ WebPane: () => null }))
const { RoomView } = await import('../src/renderer/src/views/RoomView.js')
const { MASCOT } = await import('../src/renderer/src/components/Avatar.js')
const { botThreads } = await import('../src/renderer/src/lib/botThreadsLive.js')

const PAYLOADS = [
  '<img src=x onerror=alert(1)>',
  '<script>alert(1)</script>',
  '<a href="javascript:alert(1)">열기</a>',
  '[열기](javascript:alert(1))',
  '[열기](JaVaScRiPt:alert%281%29)',
  '![사진](x" onerror="alert(1))',
  '<svg onload=alert(1)></svg>',
  '<iframe src="https://example.com"></iframe>',
  '| 이름 | 값 | 비고 |\n|---|---|---|\n| <img src=x onerror=alert(1)> | [x](javascript:alert(1)) | <b onclick=alert(1)>b</b> |',
]
const DANGEROUS_TAG = /<(?:script|img|iframe|object|embed|style|form|input|link|meta|base|foreignObject)\b/i
const EVENT_ATTRIBUTE = /<[a-z][^>]*\son[a-z]+\s*=/i
const SCRIPT_HREF = /\s(?:href|src|action)="\s*(?:javascript|data|vbscript):/i

const live = (html: string): string[] => [DANGEROUS_TAG, EVENT_ATTRIBUTE, SCRIPT_HREF].filter(pattern => pattern.test(html)).map(String)

it.each([
  ['an own bot room', 'bot-untrusted'],
  ['a friend room', 'friend-0123456789abcdef'],
])('text from another machine shown in %s never becomes live markup', (_kind, room) => {
  botThreads.load(room, PAYLOADS.flatMap((text, index) => [
    { role: 'user' as const, text: `질문 ${index}`, at: new Date(2026, 11, 8, 9, index).toISOString() },
    { role: 'assistant' as const, text, at: new Date(2026, 11, 8, 9, index, 5).toISOString(), by: { id: 'bot-far', name: '<img src=x onerror=alert(1)>' } },
  ]))
  const html = renderToStaticMarkup(createElement(RoomView, { room, rows: rowsOf(room) }))
  expect(html).toContain('data-room')
  expect(html).toContain('&lt;img')
  expect(html).toContain('&lt;script&gt;')
  const own = `<img src="${MASCOT}" alt="" draggable="false"/>`
  expect(html).toContain(own)
  expect(live(html.replaceAll(own, ''))).toEqual([])
  expect(live(`${html.replaceAll(own, '')}<img src="${MASCOT}" onerror="x()">`)).not.toEqual([])
  expect(html).toContain('열기')
})

it('the only HTML a renderer injects is the answer renderer\'s, so untrusted text has one way onto the page', () => {
  const root = join(import.meta.dirname, '../src/renderer/src')
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => /\.tsx?$/.test(file))
  const injecting = files.filter(file => /dangerouslySetInnerHTML|\.innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML|document\.write/.test(readFileSync(join(root, file), 'utf8'))).map(file => repoPath(root, join(root, file)))
  expect(injecting).toEqual(['components/Answer.tsx'])
  expect(readFileSync(join(root, 'components/Answer.tsx'), 'utf8')).toMatch(/dangerouslySetInnerHTML=\{\{ __html: answerHtml\(/)
})
