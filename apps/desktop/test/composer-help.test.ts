import { describe, expect, it } from 'vitest'
import { mentionMatches, mentionParts, mentionQuery, withMention } from '../src/renderer/src/lib/mentionHelp.js'
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_COUNT, batchRefusal, type AttachmentRefusal } from '../src/shared/attachments.js'
import { en } from '../src/renderer/src/i18n'
import { ko } from '../src/renderer/src/i18n-ko'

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
      [[file('장부.xlsx'), file('설치.exe')], 0, 'kind'],
    ]
    for (const [files, held, refused] of cases) expect(batchRefusal(files, held), files[0]!.name).toBe(refused)
  })

  it('has one sentence for every reason in both languages, and the Korean one carries no English word', () => {
    for (const reason of ['name', 'kind', 'empty', 'size', 'failed'] as const) {
      expect(en[`composer.refused.${reason}`]).toBeTruthy()
      expect(ko[`composer.refused.${reason}`]).toMatch(/[가-힣]/)
      expect(ko[`composer.refused.${reason}`].replace(/MB/g, '')).not.toMatch(/[A-Za-z]{2,}/)
    }
  })
})
