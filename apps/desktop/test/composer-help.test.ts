import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { mentionChips, mentionEdge, mentionMatches, mentionParts, mentionQuery, withMention, withoutMention } from '../src/renderer/src/lib/mentionHelp.js'
import { UserMessage } from '../src/renderer/src/components/ChatAttachment.js'
import { answerHtml } from '../src/renderer/src/markdown.js'
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_COUNT, splitBatch, type AttachmentRefusal } from '../src/shared/attachments.js'
import { refusalText } from '../src/renderer/src/lib/attachments.js'
import { en } from '../src/renderer/src/i18n'
import { ko } from '../src/renderer/src/i18n-ko'

vi.mock('../src/renderer/src/api.js', () => ({ api: {} }))

const roster = [{ id: 'a', name: '가람' }, { id: 'b', name: '가온' }, { id: 'c', name: 'Mina' }]

describe('the list that helps call a teammate in', () => {
  it('opens for an @ that starts the text or follows a space, and narrows as the name is typed', () => {
    expect(mentionQuery('@', 1)).toEqual({ at: 0, query: '' })
    expect(mentionQuery('내일 일정은 @가', 10)).toEqual({ at: 7, query: '가' })
    expect(mentionMatches(roster, '가').map(one => one.name)).toEqual(['가람', '가온'])
    expect(mentionMatches(roster, 'mi').map(one => one.name)).toEqual(['Mina'])
    expect(mentionMatches(roster, '나래')).toEqual([])
  })

  it('stays shut for an @ inside a word or an address, and once a space ends the name', () => {
    for (const [text, caret] of [['dawn@harbor.kr', 14], ['주소는 moa@', 10], ['https://site.kr/@가람', 19], ['@가람 내일', 6]] as const) expect(mentionQuery(text, caret), text).toBeNull()
  })

  it('puts the picked name in as plain text with one space after it and the caret behind that space', () => {
    expect(withMention('오늘 @가 어때', 3, 5, '가람')).toEqual({ text: '오늘 @가람 어때', caret: 7 })
    expect(withMention('@', 0, 1, 'Mina')).toEqual({ text: '@Mina ', caret: 6 })
  })

  it('marks a called name in a sent message and nothing else', () => {
    expect(mentionParts('@가람 표 좀 봐줘, mail@가온.kr 말고', ['가람', '가온'])).toEqual([{ text: '@가람', mention: true }, { text: ' 표 좀 봐줘, mail@가온.kr 말고' }])
    expect(mentionParts('그냥 글이에요', ['가람'])).toEqual([{ text: '그냥 글이에요' }])
    expect(mentionParts('@가람', [])).toEqual([{ text: '@가람' }])
  })

  it('treats a called name with spaces as one chip: Backspace or Delete takes the whole name, and the caret steps over it', () => {
    const names = ['도쿄 항공권 봇', '도쿄']
    const text = '@도쿄 항공권 봇 너 할 수 있는 게 뭐야'
    expect(mentionChips(text, [{ id: 't', name: '도쿄 항공권 봇' }, { id: 'd', name: '도쿄' }])).toEqual([{ text: '@도쿄 항공권 봇', one: { id: 't', name: '도쿄 항공권 봇' } }, { text: ' 너 할 수 있는 게 뭐야' }])
    expect(withoutMention(text, 9, names, 'Backspace')).toEqual({ text: ' 너 할 수 있는 게 뭐야', caret: 0 })
    expect(withoutMention(text, 4, names, 'Backspace')).toEqual({ text: ' 너 할 수 있는 게 뭐야', caret: 0 })
    expect(withoutMention(text, 0, names, 'Backspace')).toBeNull()
    expect(withoutMention(text, 10, names, 'Backspace')).toBeNull()
    expect(withoutMention(`가 ${text}`, 2, names, 'Delete')).toEqual({ text: '가  너 할 수 있는 게 뭐야', caret: 2 })
    expect(withoutMention(text, 9, names, 'Delete')).toBeNull()
    expect(mentionEdge(text, 1, 0, names)).toBe(9)
    expect(mentionEdge(text, 8, 9, names)).toBe(0)
    expect(mentionEdge(text, 11, 10, names)).toBe(11)
  })

  it('draws a called name in a sent message as a chip with the bot face and its name, and keeps the @ in the text so a copy reads as typed', () => {
    const html = renderToStaticMarkup(createElement(UserMessage, { text: '@도쿄 항공권 봇 너 할 수 있는 게 뭐야', roster: [{ id: 'bot-t', name: '도쿄 항공권 봇' }] }))
    const chip = /<span class="chat-mention" data-testid="mention-chip">(.*?)<\/span>도쿄 항공권 봇<\/span>/.exec(html)
    expect(chip?.[1]).toMatch(/^<span class="chat-mention-at">@<span class="avatar" data-face="character"/)
    expect(html.replace(/<[^>]+>/g, '')).toBe('@도쿄 항공권 봇 너 할 수 있는 게 뭐야')
    expect(renderToStaticMarkup(createElement(UserMessage, { text: '@도쿄 항공권 봇 안녕' }))).not.toContain('mention-chip')
  })

  it('draws a called bot in an answer as the same chip, only for bots on the room roster, and never inside code', () => {
    const roster = [{ id: 'bot-t', name: '도쿄 항공권 봇' }, { id: 'bot-m', name: 'Mina' }]
    const html = answerHtml('**@도쿄 항공권 봇** 한테 맡길게요. @Mina 도 같이 봐요. @서연 은 없어요. `@Mina`', [], roster)
    const user = renderToStaticMarkup(createElement(UserMessage, { text: '@도쿄 항공권 봇', roster }))
    expect(html).toContain(`<strong>${/<span class="chat-user-text">(.*)<\/span>$/.exec(user)![1]}</strong>`)
    expect(html.match(/data-testid="mention-chip"/g)).toHaveLength(2)
    expect(html).toContain('<code>@Mina</code>')
    expect(html.replace(/<[^>]+>/g, '')).toContain('@도쿄 항공권 봇 한테 맡길게요. @Mina 도 같이 봐요. @서연 은 없어요.')
    expect(answerHtml('@도쿄 항공권 봇 <b>', [])).not.toContain('mention-chip')
    expect(answerHtml('@도쿄 항공권 봇 <b>', [], roster)).toContain('&lt;b&gt;')
  })
})

describe('a file the composer will not take', () => {
  const file = (name: string, size = 10) => ({ name, size })
  it('is refused for exactly one reason: too many, a bad name, a kind it cannot read, empty, or too big', () => {
    const cases: [ReturnType<typeof file>[], number, AttachmentRefusal | null][] = [
      [[file('장부.xlsx')], 0, null],
      [[file('장부.xlsx')], ATTACHMENT_MAX_COUNT, 'count'],
      [[file('../밖.txt')], 0, 'name'],
      [[file('설치.exe')], 0, 'kind'],
      [[file('빈 메모.txt', 0)], 0, 'empty'],
      [[file('영상.mp4', ATTACHMENT_MAX_BYTES + 1)], 0, 'size'],
    ]
    for (const [files, held, refused] of cases) expect(splitBatch(files, held).refused[0]?.why ?? null, files[0]!.name).toBe(refused)
  })

  it('keeps the good files of a batch and names each one it refuses', () => {
    const batch = [file('분기 보고.docx'), file('가족사진.heic'), file('회의록.hwpx'), file('옛 문서.hwp'), file('메모.md')]
    const { kept, refused } = splitBatch(batch, ATTACHMENT_MAX_COUNT - 2)
    expect(kept.map(one => one.name)).toEqual(['분기 보고.docx', '회의록.hwpx'])
    expect(refused).toEqual([{ name: '가족사진.heic', why: 'kind' }, { name: '옛 문서.hwp', why: 'kind' }, { name: '메모.md', why: 'count' }])
    const line = refusalText(refused)
    for (const name of ['가족사진.heic', '옛 문서.hwp', '메모.md']) expect(line).toContain(name)
  })

  it('has one sentence for every reason in both languages, and the Korean one carries no English word', () => {
    for (const reason of ['name', 'kind', 'empty', 'size', 'failed'] as const) {
      expect(en[`composer.refused.${reason}`]).toBeTruthy()
      expect(ko[`composer.refused.${reason}`]).toMatch(/[가-힣]/)
      expect(ko[`composer.refused.${reason}`].replace(/MB/g, '')).not.toMatch(/[A-Za-z]{2,}/)
    }
  })
})
