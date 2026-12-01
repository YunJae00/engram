import { describe, expect, it } from 'vitest'
import { cometChannel, createCometThreads } from '../src/renderer/src/lib/cometThreads.js'
import { threadT } from '../src/renderer/src/lib/threadLang.js'
import { drawnBubbles } from '../src/renderer/src/markdown.js'
import { sidebarPreview } from '../src/renderer/src/lib/sidebarPreview.js'
import { SPEAK_RULE } from '../../../packages/core/src/prompt.js'
import { judged, JUDGED, openRuleLines } from '../../../packages/core/test/rules.js'

const BOT = 'bot-stop-1'
const channel = cometChannel(BOT)

const streaming = (ask: string, partial: string) => {
  const store = createCometThreads(BOT)
  store.begin(BOT, ask)
  if (partial) store.handleEvent({ type: 'chat:token', channel, text: partial })
  return store
}

describe('stopping an answer', () => {
  it('keeps a cut answer and adds the thread-language stopped line', () => {
    expect(threadT('ko')('bubble.stopped')).toBe('멈췄어요.')
    expect(threadT('en')('bubble.stopped')).toBe('Stopped.')
    const store = streaming('정리해줘', '회의 안건을 정리했어요')
    expect(store.stop(BOT, 'x', threadT('ko')('bubble.stopped'))).toBe('멈췄어요.')
    const messages = store.thread(BOT).messages
    expect(messages.map(m => m.text)).toEqual(['정리해줘', '회의 안건을 정리했어요', '멈췄어요.'])
    expect(messages[1]).toMatchObject({ progress: true, streaming: false })
    expect(messages[2]).toMatchObject({ role: 'assistant', work: [] })
    expect(messages.some(m => m.streaming)).toBe(false)
  })

  it('stack-18 (T3): a stop said under an answer already shown is answered under the person\'s words, not above them', () => {
    const store = streaming('부산 대구 광주 미세먼지 각각 알아봐', '셋 나눠서 볼게요.')
    store.noteUser(BOT, '그만해')
    expect(store.stop(BOT, 'x', '멈췄어요.')).toBe('멈췄어요.')
    expect(store.thread(BOT).messages.map(m => m.text)).toEqual(['부산 대구 광주 미세먼지 각각 알아봐', '셋 나눠서 볼게요.', '그만해', '멈췄어요.'])
  })

  it('shows the stopped text in an empty bubble', () => {
    const store = streaming('Tidy', '')
    expect(store.stop(BOT, 'Stopped.', 'Stopped.')).toBe('Stopped.')
    expect(store.thread(BOT).messages.map(m => m.text)).toEqual(['Tidy', 'Stopped.'])
  })

  it('draws a stopped or unfinished answer as its own words, with no carry-on reply under it', () => {
    expect(drawnBubbles({ text: '멈췄어요.' }, 'ko')).toEqual(['멈췄어요.'])
    expect(drawnBubbles({ text: '한 일: 없음\n답을 마치지 못하고 끝났어요.\n다음: …' }, 'ko').join('\n')).not.toContain('이어서 해줘')
    expect(drawnBubbles({ text: 'Stopped.' }, 'en')).toEqual(['Stopped.'])
    expect(drawnBubbles({ text: 'Stopped here. Done so far: read' }, 'en')).toEqual(['Stopped here. Done so far: read'])
    expect(drawnBubbles({ text: '회의 안건을 정리했어요' }, 'ko')).toEqual(['회의 안건을 정리했어요'])
  })
})

describe('sidebar preview', () => {
  it('turns a markdown table answer into one plain line', () => {
    const text = '정리했어요.\n\n---\n## 안건\n| 번호 | 안건 |\n|---|---|\n| 1 | 예산 |\n- 메모 **굵게** [링크](https://x.y)'
    for (const input of [text, text.replace(/\s+/g, ' ')]) {
      const preview = sidebarPreview(input)
      expect(preview).not.toMatch(/[|#*]|---/)
      expect(preview).toContain('번호 안건')
      expect(preview).toContain('링크')
    }
    expect(sidebarPreview(text)).not.toMatch(/ - /)
  })
})

describe('voice', () => {
  it('drafts self-contained asks without a notes lookup', () => {
    expect(judged(SPEAK_RULE, openRuleLines().join('\n'))).toEqual(JUDGED)
    expect(openRuleLines().join('\n').split(SPEAK_RULE)).toHaveLength(2)
    expect(SPEAK_RULE).not.toContain('지난번')
  })
})
