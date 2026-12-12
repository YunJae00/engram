import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { arrivalFocus, entry, type Entry, type FocusSeen } from '../src/renderer/src/lib/arrival.js'
import { choiceCard, choiceCommand, Choices } from '../src/renderer/src/components/Choices.js'

interface Frame { room: string; card?: { question: string; options: string[] }; draft?: string }

function play(frames: Frame[]): boolean[] {
  let slot: Entry | null = null
  let seen: FocusSeen | null = null
  return frames.map(({ room, card, draft = '' }) => {
    slot = entry(slot, room, card ? ['ask'] : [])
    if (!card) { seen = null; return false }
    seen = arrivalFocus(seen, room, choiceCard(card.question, card.options), slot!.entered.includes('ask'), card.options.length > 0 && !draft.trim())
    return seen.focus
  })
}

const laundry = { question: '세탁소에 언제 맡길까요?', options: ['오늘 저녁', '내일 아침', '주말'] }
const camping = { question: '캠핑 장비는 누가 챙길까요?', options: ['지우', '서연'] }

describe('a choice card takes focus exactly when it arrives', () => {
  it('a card that arrives in an open room focuses its first option on its first render', () => {
    expect(play([{ room: 'r' }, { room: 'r', card: laundry }])).toEqual([false, true])
  })

  it('a second, different ask focuses its own first option, whether the card stayed or left in between', () => {
    expect(play([{ room: 'r' }, { room: 'r', card: laundry }, { room: 'r', card: camping }])).toEqual([false, true, true])
    expect(play([{ room: 'r' }, { room: 'r', card: laundry }, { room: 'r' }, { room: 'r', card: camping }])).toEqual([false, true, false, true])
  })

  it('a re-render of the same ask never moves focus again, even after the person moved away and cleared the composer', () => {
    expect(play([{ room: 'r' }, { room: 'r', card: laundry }, { room: 'r', card: laundry }, { room: 'r', card: laundry, draft: '음' }, { room: 'r', card: laundry }])).toEqual([false, true, false, false, false])
  })

  it('a card arriving while the person is typing in the composer leaves the composer alone, and does not grab focus later', () => {
    expect(play([{ room: 'r' }, { room: 'r', card: laundry, draft: '화분은' }, { room: 'r', card: laundry }])).toEqual([false, false, false])
  })

  it('opening a room whose ask was already open does not steal focus; switching rooms does not either', () => {
    expect(play([{ room: 'r', card: laundry }, { room: 'r', card: laundry }])).toEqual([false, false])
    expect(play([{ room: 'a' }, { room: 'a', card: laundry }, { room: 'b', card: camping }])).toEqual([false, true, false])
  })

  it('a plain question that turns into a choice in place focuses the first option when the options land', () => {
    const plain = { question: laundry.question, options: [] }
    expect(play([{ room: 'r' }, { room: 'r', card: plain }, { room: 'r', card: laundry }])).toEqual([false, false, true])
    expect(play([{ room: 'r', card: plain }, { room: 'r', card: laundry }])).toEqual([false, true])
  })

  it('right after arrival the focused first option answers number keys, arrows and Enter with no Tab', () => {
    expect(choiceCommand('2', laundry.options.length, 0)).toEqual({ pick: 1 })
    expect(choiceCommand('ArrowDown', laundry.options.length, 0)).toEqual({ move: 1 })
    expect(choiceCommand('Enter', laundry.options.length, 0)).toEqual({ pick: 0 })
    const html = renderToStaticMarkup(createElement(Choices, { room: 'r', entered: true, ...laundry, draft: '', lang: 'ko' }))
    expect(html).toMatch(/role="group"[^>]*>[\s\S]*class="decision-options"><button[^>]*>오늘 저녁<\/button>/)
  })
})

describe('arrival focus has one home', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap(name => { const path = join(dir, name); return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [] })
  const SRC = join(import.meta.dirname, '../src/renderer/src')

  it('a decision card never moves focus by itself; arrival focus only goes through useArrivalFocus, so no card can record an ask and skip focusing it', () => {
    const cards = files(SRC).filter(file => /<DecisionCard\b/.test(readFileSync(file, 'utf8')))
    expect(cards.length).toBeGreaterThan(4)
    expect(cards.filter(file => /useEffect\([\s\S]{0,600}?\.focus\(\)/.test(readFileSync(file, 'utf8')))).toEqual([])
    expect(files(SRC).filter(file => /export function useArrivalFocus/.test(readFileSync(file, 'utf8')))).toEqual([join(SRC, 'lib/arrival.ts')])
    expect(readFileSync(join(SRC, 'components/Choices.tsx'), 'utf8')).toContain('useArrivalFocus<HTMLDivElement>(room, shown, entered,')
  })
})
