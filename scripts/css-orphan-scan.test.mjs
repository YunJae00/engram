import assert from 'node:assert/strict'
import { test } from 'node:test'
import { definedClasses, unusedClasses } from './css-orphan-scan.mjs'

const sheet = definedClasses('.card { } .card-open { } .tone-warm { } .tone-cool { } .ghost { } .preview { } .row.dim { } .cell { } .mark { } /* .gone { } */')

test('a class is in use when a component writes it as a class, in any of the ways a class is written', () => {
  const sources = [
    'const A = ({ open, tone }) => <div className={`card${open ? " card-open" : ""} tone-${tone}`} />',
    "const html = '<td class=\"cell\">' + text + '</td>'",
    "node.closest('.row')?.classList.add('dim'); const el = document.querySelector('.mark')",
  ]
  assert.deepEqual(unusedClasses(sheet, sources), ['ghost', 'preview'])
})

test('a variable, a key or a sentence that happens to share a class name does not keep its rule alive', () => {
  const sources = ['const preview = load(); const ghost = t("ghost.title"); const line = "the ghost of a preview, card and all"']
  assert.deepEqual(unusedClasses(sheet, sources), ['card', 'card-open', 'cell', 'dim', 'ghost', 'mark', 'preview', 'row', 'tone-cool', 'tone-warm'])
})

test('a class the page shell itself carries is in use', () => {
  assert.deepEqual(unusedClasses(new Set(['boot', 'stray']), [], '<div id="boot" class="boot"></div>'), ['stray'])
})
