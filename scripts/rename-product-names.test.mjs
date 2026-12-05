import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renamed, wordMap } from './rename-product-names.mjs'

test('a word is renamed in every case it is written in, and an exact entry goes first', () => {
  const map = wordMap({ kite: 'bird', otterSkin: 'sealFur', lark: 'wren' })
  assert.deepEqual(map.slice(0, 4), [['otterSkin', 'sealFur'], ['KITE', 'BIRD'], ['Kite', 'Bird'], ['kite', 'bird']])
  assert.equal(renamed('KiteView kites KITE_TOKEN otterSkin lark-path', map), 'BirdView birds BIRD_TOKEN sealFur wren-path')
  assert.equal(renamed('nothing to change', map), 'nothing to change')
})
