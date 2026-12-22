import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { GROUND, SCRIM, TITLE_HEIGHT, titleBarColors } from '../src/main/title-bar.js'

it('with a sheet open the window buttons Windows draws itself sit under the same dim layer as the page, in both themes, and come back when it closes', () => {
  expect(titleBarColors(false, false, false)).toEqual({ color: GROUND.light, symbolColor: '#4A4B50' })
  expect(titleBarColors(false, true, false)).toEqual({ color: '#C1C1C2', symbolColor: '#3E3F44' })
  expect(titleBarColors(true, false, false)).toEqual({ color: GROUND.dark, symbolColor: '#C9C9CD' })
  expect(titleBarColors(true, true, false)).toEqual({ color: '#0E0E0F', symbolColor: '#656567' })
  const tokens = readFileSync(new URL('../src/renderer/src/tokens.css', import.meta.url), 'utf8')
  const scrims = [...tokens.matchAll(/--scrim: rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/g)].map(m => ({ rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: Number(m[4]) }))
  expect(scrims).toEqual([SCRIM.light, SCRIM.dark])
})

it('the window buttons are as tall as the title row the page draws, also while the window has not said how tall they are', () => {
  const tokens = readFileSync(new URL('../src/renderer/src/tokens.css', import.meta.url), 'utf8')
  expect(tokens).toContain(`--title-height: ${TITLE_HEIGHT}px;`)
  expect(tokens).toContain('env(titlebar-area-height, var(--title-height))')
  const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
  expect(main.match(/titleBarColors\(.*height: \w+/g)?.map(use => use.split('height: ')[1])).toEqual(['TITLE_HEIGHT', 'TITLE_HEIGHT'])
})

it('with the list alone in the window the buttons take the colour of the list, dimmed like the page under a sheet', () => {
  const tokens = readFileSync(new URL('../src/renderer/src/tokens.css', import.meta.url), 'utf8')
  const [light, dark] = [...tokens.matchAll(/--bg-sidebar: (#[0-9A-F]{6});/g)].map(match => match[1])
  expect(titleBarColors(false, false, true)).toEqual({ color: light, symbolColor: '#4A4B50' })
  expect(titleBarColors(true, false, true)).toEqual({ color: dark, symbolColor: '#C9C9CD' })
  expect(titleBarColors(false, true, true)).toEqual({ color: '#BBBBBD', symbolColor: '#3E3F44' })
  expect(titleBarColors(true, true, true)).toEqual({ color: '#111112', symbolColor: '#656567' })
})

it('every sheet with a dim layer asks the window to dim its buttons', () => {
  for (const file of ['list/Sheets.tsx', 'views/SettingsView.tsx']) expect(readFileSync(new URL(`../src/renderer/src/${file}`, import.meta.url), 'utf8')).toContain('useDimmedTitleBar()')
  const scrims = ['list/Sheets.tsx', 'views/SettingsView.tsx', 'components/SettingsLoading.tsx'].filter(file => readFileSync(new URL(`../src/renderer/src/${file}`, import.meta.url), 'utf8').includes('sheet-scrim'))
  expect(scrims).toEqual(['list/Sheets.tsx', 'views/SettingsView.tsx', 'components/SettingsLoading.tsx'])
})
