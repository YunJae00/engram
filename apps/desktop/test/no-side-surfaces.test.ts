import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '../../..')
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(one => one.isDirectory() ? files(join(dir, one.name)) : /\.tsx?$/.test(one.name) ? [join(dir, one.name)] : [])
const text = (dir: string) => files(resolve(ROOT, dir)).map(file => readFileSync(file, 'utf8')).join('\n')
const main = text('apps/desktop/src/main')
const preload = text('apps/desktop/src/preload')
const renderer = text('apps/desktop/src/renderer/src')
const product = [main, preload, renderer, text('packages/core/src')].join('\n')

const CHANNELS = ['study:list', 'study:answer', 'errand:start', 'errand:wallDone', 'habits:list', 'habits:answer']
const BRIDGE = ['studyList', 'studyAnswer', 'errandStart', 'errandWallDone', 'habitsList', 'habitsAnswer']

describe('no screen outside chat can start work or put a card up', () => {
  it.each(CHANNELS)('main answers no %s request', channel => {
    expect(main).not.toContain(`'${channel}'`)
  })

  it.each(CHANNELS)('the bridge sends no %s request', channel => {
    expect(preload).not.toContain(`'${channel}'`)
  })

  it.each(BRIDGE)('the renderer has no %s call', member => {
    expect(renderer).not.toMatch(new RegExp(`\\b${member}\\b`))
  })

  it.each(['offer_study', 'study_findings'])('no model is handed a %s tool', name => {
    expect(product).not.toContain(name)
  })
})
