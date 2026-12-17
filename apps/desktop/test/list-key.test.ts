import { expect, it } from 'vitest'
import { listKey } from '../src/renderer/src/lib/listKey.js'

type Keys = Parameters<typeof listKey>[0]
const press = (over: Partial<Keys>): Keys => ({
  key: '', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false, keyCode: 0, ...over,
})

it('Cmd or Ctrl+N makes a new bot, Cmd or Ctrl+K or F goes to search, on either key case', () => {
  for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
    expect(listKey(press({ key: 'n', ...mod }))).toEqual({ to: 'new' })
    expect(listKey(press({ key: 'N', ...mod }))).toEqual({ to: 'new' })
    expect(listKey(press({ key: 'k', ...mod }))).toEqual({ to: 'search' })
    expect(listKey(press({ key: 'F', ...mod }))).toEqual({ to: 'search' })
  }
})

it('Cmd or Ctrl+1 to 9 opens that row, counted from 0; 0 and plain digits do nothing', () => {
  expect(listKey(press({ key: '1', metaKey: true }))).toEqual({ to: 'row', at: 0 })
  expect(listKey(press({ key: '9', ctrlKey: true }))).toEqual({ to: 'row', at: 8 })
  expect(listKey(press({ key: '0', ctrlKey: true }))).toBeNull()
  expect(listKey(press({ key: '3' }))).toBeNull()
})

it('Alt+Up and Alt+Down step to the room before or after; plain arrows are left to the list', () => {
  expect(listKey(press({ key: 'ArrowUp', altKey: true }))).toEqual({ to: 'step', by: -1 })
  expect(listKey(press({ key: 'ArrowDown', altKey: true }))).toEqual({ to: 'step', by: 1 })
  expect(listKey(press({ key: 'ArrowDown' }))).toBeNull()
  expect(listKey(press({ key: 'ArrowDown', altKey: true, metaKey: true }))).toBeNull()
})

it('IME composition, Shift, Alt with a letter and other keys are not list keys', () => {
  expect(listKey(press({ key: 'n', metaKey: true, isComposing: true }))).toBeNull()
  expect(listKey(press({ key: 'k', metaKey: true, keyCode: 229 }))).toBeNull()
  expect(listKey(press({ key: 'n', metaKey: true, shiftKey: true }))).toBeNull()
  expect(listKey(press({ key: '2', ctrlKey: true, shiftKey: true }))).toBeNull()
  expect(listKey(press({ key: 'n', ctrlKey: true, altKey: true }))).toBeNull()
  expect(listKey(press({ key: 'ArrowUp', altKey: true, isComposing: true }))).toBeNull()
  expect(listKey(press({ key: 'p', metaKey: true }))).toBeNull()
  expect(listKey(press({ key: 'n' }))).toBeNull()
})
