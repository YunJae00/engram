import assert from 'node:assert/strict'
import { test } from 'node:test'
import { definedClasses, pointerFocusRings, selectedClasses, selectorDrift, unscopedSelectors, unusedClasses, windowGeometry } from './css-orphan-scan.mjs'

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

test('an end-to-end selector names the classes inside locator, query and closest strings, not file names or plain words', () => {
  const spec = "page.locator('.shelf > .crate[data-kind=\"a\"]'); node.querySelector(`.lid-${size}`); el.closest('.pallet'); launch('out/main/index.js'); const word = 'the .label text'"
  assert.deepEqual([...selectedClasses(spec)].sort(), ['crate', 'lid-', 'pallet', 'shelf'])
})

test('a spec that selects a class the components stopped writing fails, and a listed stale class must leave the list once fixed', () => {
  const sources = ['const Shelf = () => <div className="shelf"><span className="crate" /></div>']
  const specs = { 'warehouse.spec.ts': "page.locator('.shelf .bin'); page.locator('.crate')", 'yard.spec.ts': "page.locator('.shelf')" }
  assert.deepEqual(selectorDrift(specs, sources, '', {}), [{ spec: 'warehouse.spec.ts', name: 'bin', stale: true }])
  assert.deepEqual(selectorDrift(specs, sources, '', { 'warehouse.spec.ts': ['bin'] }), [])
  assert.deepEqual(selectorDrift(specs, sources, '', { 'warehouse.spec.ts': ['bin'], 'yard.spec.ts': ['crate'], 'gone.spec.ts': ['bin'] }), [
    { spec: 'yard.spec.ts', name: 'crate', stale: false },
    { spec: 'gone.spec.ts', name: '', stale: false },
  ])
})

test('a feature stylesheet may not style elements app-wide: a selector with no class outside :where() is reported, scoped and base ones are not', () => {
  const css = `label:has(> input[type='checkbox']) { display: flex } .pick-row > input, select { width: 16px } .markdown-table th { padding: 0 }
    :where(button[aria-pressed]) { color: red } * { margin: 0 } :root { --x: 1 } @media (prefers-reduced-motion) { *::before { animation: none } textarea { resize: none } }
    @keyframes spin { from { opacity: 0 } 50% { opacity: 1 } } /* p { color: red } */`
  assert.deepEqual(unscopedSelectors(css), ["label:has(> input[type='checkbox'])", 'select', 'textarea'])
})

test('a focus ring is drawn only for keyboard focus: :focus and :focus-within rings are reported, :focus-visible and non-ring focus rules are not', () => {
  const css = `.pick-row:focus-within { outline: 2px solid gray } input:focus, .note:focus-visible { box-shadow: 0 0 0 3px blue }
    .field:has(:focus-visible) { border-color: blue } .tools:focus-within { opacity: 1 } /* .old:focus { outline: 0 } */
    @media (forced-colors: active) { .chip:focus { border-color: Highlight } }`
  assert.deepEqual(pointerFocusRings(css), ['.pick-row:focus-within', 'input:focus', '.chip:focus'])
})

test('only the token file reads the platform or the title-bar area: a platform selector or a titlebar-area value elsewhere is reported', () => {
  const css = `:root:not([data-platform="win32"]) .dock { margin-left: 90px } .dock-tools { padding-right: calc(100vw - env(titlebar-area-width)) }
    .dock-tools { padding-right: var(--title-end) } .tray { top: calc(var(--title-below) + 8px) } /* [data-platform] .old { right: 9px } */`
  assert.deepEqual(windowGeometry(css), [':root:not([data-platform="win32"]) .dock', '.dock-tools'])
})
