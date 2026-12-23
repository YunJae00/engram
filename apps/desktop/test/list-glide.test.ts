import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { glide } from '../src/renderer/src/list/useGlide.js'

const block = (offsetTop: number, motion?: string) => {
  const moves: { from: string | undefined; to: string | undefined; options: KeyframeAnimationOptions }[] = []
  return { offsetTop, dataset: { motion }, style: { top: '' }, moves, animate: (frames: { transform: string }[], options: KeyframeAnimationOptions) => { moves.push({ from: frames[0]?.transform, to: frames.at(-1)?.transform, options }) } }
}

it('what is below a new row starts where it was and moves to its new place on the given clock, by as much as it was pushed', () => {
  const above = block(0), fresh = block(62, 'enter'), next = block(124), section = block(262)
  glide([above, fresh, next, section], new Map([[above, 0], [next, 62], [section, 138]]), 320, 'curve')
  expect(above.moves).toEqual([])
  expect(fresh.moves).toEqual([])
  expect(next.moves).toEqual([{ from: 'translateY(-62px)', to: 'translateY(0)', options: { duration: 320, easing: 'curve', composite: 'add' } }])
  expect(section.moves[0]!.from).toBe('translateY(-124px)')
})

it('what leaves is held at its last place, and what was below it moves up from where it was', () => {
  const head = block(0, 'leave'), gone = block(0, 'leave'), below = block(62)
  for (const one of [head, gone]) Object.defineProperty(one, 'offsetTop', { get: () => parseFloat(one.style.top) || 0 })
  glide([head, gone, below], new Map([[head, 62], [gone, 94], [below, 156]]), 320, 'curve')
  expect([head.style.top, gone.style.top, below.style.top]).toEqual(['62px', '94px', ''])
  expect([head.moves, gone.moves]).toEqual([[], []])
  expect(below.moves[0]!.from).toBe('translateY(94px)')
})

it('under reduced motion nothing moves, and what leaves still keeps its place', () => {
  const gone = block(0, 'leave'), below = block(0)
  glide([gone, below], new Map([[gone, 62], [below, 124]]), 0, 'curve')
  expect(below.moves).toEqual([])
  expect(gone.style.top).toBe('62px')
})

it('every sheet, menu and side panel leaves through the one leaving helper, with an exit of the same length as its wait', () => {
  const read = (name: string) => readFileSync(new URL(`../src/renderer/src/${name}`, import.meta.url), 'utf8')
  const css = `${read('list.css')}\n${read('room.css')}`
  const length = (selector: string) => css.split('\n').find(line => line.startsWith(`${selector} {`))?.match(/var\((--motion[\w-]*)\)/)?.[1]
  for (const [file, box, selector] of [
    ['list/Sheets.tsx', 'sheet-scrim', ".sheet-scrim[data-motion='exit']"],
    ['views/SettingsView.tsx', 'sheet-scrim', ".sheet-scrim[data-motion='exit'] > .sheet"],
    ['list/ListWindow.tsx', 'list-menu', ".list-menu[data-motion='exit']"],
    ['components/ChatComposer.tsx', 'chat-add-menu', ":is(.chat-add-menu, .mention-list)[data-motion='exit']"],
    ['components/ChatComposer.tsx', 'mention-list', ":is(.chat-add-menu, .mention-list)[data-motion='exit']"],
    ['components/WorkPanel.tsx', 'work-panel', ".work-panel[data-motion='exit']"],
  ] as const) {
    const source = read(file), name = source.match(new RegExp(`ref=\\{(\\w+)\\} (?:id=\\{\\w+\\} )?className="${box}"`))?.[1]
    expect(name, `${file} ${box}`).toBeDefined()
    expect(source.match(new RegExp(`\\[\\w*,? ?${name}\\] = useLeaving<\\w+>\\('(--motion[\\w-]*)'\\)`))?.[1], `${file} ${box}`).toBe(length(selector))
  }
})
