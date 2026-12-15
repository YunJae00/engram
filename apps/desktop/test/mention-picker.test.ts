import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { choseongOf, mentionMatches, mentionNotices, type Callable } from '../src/renderer/src/lib/mentionHelp.js'

const INITIALS = 19
const SYLLABLES = 0xac00, PER_INITIAL = 588
const compatibility = [0x3131, 0x3132, 0x3134, 0x3137, 0x3138, 0x3139, 0x3141, 0x3142, 0x3143, 0x3145, 0x3146, 0x3147, 0x3148, 0x3149, 0x314a, 0x314b, 0x314c, 0x314d, 0x314e]

it('every one of the nineteen leading consonants, typed as the keyboard gives it, finds the names that start with it', () => {
  expect(compatibility).toHaveLength(INITIALS)
  for (let initial = 0; initial < INITIALS; initial++) {
    const syllable = String.fromCodePoint(SYLLABLES + initial * PER_INITIAL), typed = String.fromCodePoint(compatibility[initial]!)
    const roster = [{ id: 'hit', name: syllable }, { id: 'other', name: String.fromCodePoint(SYLLABLES + ((initial + 1) % INITIALS) * PER_INITIAL) }]
    expect(mentionMatches(roster, typed).map(one => one.id), typed).toEqual(['hit'])
    expect(choseongOf(syllable)).toBe(String.fromCodePoint(0x1100 + initial))
  }
})

const roster: Callable[] = [
  { id: 'everyone', name: '모두', section: 'room', everyone: true },
  { id: 'han', name: '한빛', section: 'room' },
  { id: 'seo', name: '서이', section: 'room', working: true },
  { id: 'jin', name: '진솔', section: 'room' },
  { id: 'seol', name: '설아', section: 'mine', queued: 2 },
  { id: 'friend-x', name: '서리', section: 'friend', owner: '보라', on: true },
]

it('the picker keeps the room first, then my other bots, then friends\' bots, and filters by letters or leading consonants, also while a syllable is being composed', () => {
  expect(mentionMatches(roster, '').map(one => one.section)).toEqual(['room', 'room', 'room', 'room', 'mine', 'friend'])
  expect(mentionMatches(roster, '서').map(one => one.id)).toEqual(['seo', 'friend-x'])
  expect(mentionMatches(roster, 'ㅅ').map(one => one.id)).toEqual(['seo', 'jin', 'seol', 'friend-x'])
  expect(mentionMatches(roster, 'ㅈㅅ').map(one => one.id)).toEqual(['jin'])
  expect(mentionMatches(roster, '설').map(one => one.id)).toEqual(['seol'])
  expect(mentionMatches(roster, '아무개')).toEqual([])
})

it('a busy bot named in the draft brings the answers-after-its-work notice, a bot from outside the group the invite notice, and a member neither', () => {
  expect(mentionNotices('@서이 점심 메뉴 골라줘', roster, true)).toEqual({ busy: roster[2] })
  expect(mentionNotices('@설아 들어와서 봐줘', roster, true)).toEqual({ invite: roster[4], busy: roster[4] })
  expect(mentionNotices('@설아 봐줘', roster, false)).toEqual({ busy: roster[4] })
  expect(mentionNotices('@한빛 고마워', roster, true)).toEqual({})
  expect(mentionNotices('@모두 회의 시작해요', roster, true)).toEqual({})
  expect(renderToStaticMarkup(createElement('p', null, mentionMatches(roster, 'ㅎ')[0]?.name))).toBe('<p>한빛</p>')
})
