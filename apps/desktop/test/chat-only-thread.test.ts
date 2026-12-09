import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ThinkingDots } from '../src/renderer/src/components/Thinking.js'
import { threadWords } from '../src/renderer/src/lib/threadLang.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: {} }))

const SRC = resolve(import.meta.dirname, '../src/renderer/src')
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(one => one.isDirectory() ? files(join(dir, one.name)) : /\.(tsx?|css)$/.test(one.name) ? [join(dir, one.name)] : [])

describe('a question the teammate asked', () => {
  it('draws its options only as chips in the chat column of the room, and no choice card anywhere', () => {
    expect(existsSync(join(SRC, 'components/ThreadOffers.tsx'))).toBe(false)
    expect(files(SRC).filter(file => /bots-choice|ThreadOffers|sendBotReply/.test(readFileSync(file, 'utf8')))).toEqual([])
    expect(files(SRC).filter(file => /<Choices\b/.test(readFileSync(file, 'utf8')))).toEqual([join(SRC, 'views/RoomView.tsx')])
  })
})

describe('the waiting line in a Korean thread', () => {
  it('is a typing bubble with no tooltip, no words of its own and a Korean name', () => {
    const html = renderToStaticMarkup(createElement(ThinkingDots))
    expect(html).not.toMatch(/title=/)
    expect(html.replace(/<[^>]+>/g, '').trim()).toBe('')
    expect(html).toContain('aria-hidden="true"')
    expect(threadWords('ko').typing).not.toMatch(/[A-Za-z]{2,}/)
    expect(readFileSync(join(SRC, 'components/BotMessages.tsx'), 'utf8')).toMatch(/data-testid="bots-typing" role="status" aria-label=\{typing \?\? undefined\}><ThinkingDots \/>/)
  })
})

describe('an attached file in a Korean thread', () => {
  it('has no English beside the file\'s own name, in the card or in any line it can show', async () => {
    const { UserMessage } = await import('../src/renderer/src/components/ChatAttachment.js')
    const id = `${'0'.repeat(36)}-보고서.txt`
    const html = renderToStaticMarkup(createElement(UserMessage, { text: '이거 요약해줘', attachments: [id], lang: 'ko' }))
    expect(html).toContain('보고서.txt')
    expect(html.replace(/보고서\.txt/g, '').replace(/aria-label="([^"]*)"/g, ' $1 ').replace(/<[^>]+>/g, ' ')).not.toMatch(/[A-Za-z]{2,}/)
    const ko = threadWords('ko').attachment, en = threadWords('en').attachment
    expect(Object.keys(ko)).toEqual(Object.keys(en))
    for (const line of Object.values(ko)) expect(typeof line === 'function' ? line('') : line).not.toMatch(/[A-Za-z]{2,}/)
    expect(readFileSync(join(SRC, 'components/BotMessages.tsx'), 'utf8')).toContain('<UserMessage text={m.text} attachments={m.attachments} lang={lang} names={names} />')
    expect(renderToStaticMarkup(createElement(UserMessage, { text: 'summarize', attachments: [id], lang: 'en' }))).toContain('Loading preview…')
  })
})
