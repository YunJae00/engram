import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { GROUND, SCRIM, titleBarColors } from '../src/main/title-bar.js'

it('with a sheet open the window buttons Windows draws itself sit under the same dim layer as the page, in both themes, and come back when it closes', () => {
  expect(titleBarColors(false, false)).toEqual({ color: GROUND.light, symbolColor: '#4A4B50' })
  expect(titleBarColors(false, true)).toEqual({ color: '#C1C1C2', symbolColor: '#3E3F44' })
  expect(titleBarColors(true, false)).toEqual({ color: GROUND.dark, symbolColor: '#C9C9CD' })
  expect(titleBarColors(true, true)).toEqual({ color: '#0E0E0F', symbolColor: '#656567' })
  const tokens = readFileSync(new URL('../src/renderer/src/tokens.css', import.meta.url), 'utf8')
  const scrims = [...tokens.matchAll(/--scrim: rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/g)].map(m => ({ rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: Number(m[4]) }))
  expect(scrims).toEqual([SCRIM.light, SCRIM.dark])
})

it('every sheet with a dim layer asks the window to dim its buttons', () => {
  for (const file of ['list/Sheets.tsx', 'views/SettingsView.tsx']) expect(readFileSync(new URL(`../src/renderer/src/${file}`, import.meta.url), 'utf8')).toContain('useDimmedTitleBar()')
  const scrims = ['list/Sheets.tsx', 'views/SettingsView.tsx', 'components/SettingsLoading.tsx'].filter(file => readFileSync(new URL(`../src/renderer/src/${file}`, import.meta.url), 'utf8').includes('sheet-scrim'))
  expect(scrims).toEqual(['list/Sheets.tsx', 'views/SettingsView.tsx', 'components/SettingsLoading.tsx'])
})
