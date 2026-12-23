import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { motionFiles, scanMotion } from './motion-scan.mjs'

const GLOBAL = '@media (prefers-reduced-motion: reduce) { *, *::before { animation: none !important; transition: none !important; } }'
const shared = (extra = '') => ({ file: 'src/motion.css', text: `@keyframes rise { from { opacity: 0; } }\n.rise { animation: rise var(--motion) var(--ease); }\n${extra}\n${GLOBAL}` })
const tokens = { file: 'src/tokens.css', text: ':root { --motion: 160ms; --ease: cubic-bezier(0.2, 0.8, 0.2, 1); --ease-linear: linear; transition: none; }' }
const scan = (sheets, sources) => scanMotion([tokens, shared(), ...sheets], sources)

test('a sheet that moves only through the tokens and shared keyframes passes', () => {
  const panel = { file: 'src/panel.css', text: '.panel { animation: rise var(--motion-slow) var(--ease) both; transition: opacity var(--motion) var(--ease-in-out), transform var(--motion) var(--ease); }\n.dot { animation: blink var(--motion-loop) var(--ease-linear) infinite; animation-delay: calc(var(--motion) * 2); }\n@keyframes blink { 50% { opacity: 0; } }\n@media (prefers-reduced-motion: reduce) { .dot { opacity: 0.6; } }' }
  assert.deepEqual(scan([panel], [{ file: 'src/Panel.tsx', text: "node.style.animation = 'none'\nconst style = { transition: 'opacity var(--motion) var(--ease)' }" }]), [])
})

test('a duration or an easing written out in an animation or transition fails, in every spelling', () => {
  for (const value of ['opacity 200ms var(--ease)', 'opacity var(--motion) ease-out', 'left var(--motion) cubic-bezier(0.2, 0.8, 0.2, 1)', 'width 0.9s var(--ease)', 'opacity var(--motion) steps(4)', 'opacity var(--motion) linear']) {
    const hits = scan([{ file: 'src/card.css', text: `.card { transition: ${value}; }` }])
    assert.equal(hits.length, 1, value)
    assert.match(hits[0], /src\/card\.css:1 raw duration or easing in transition/)
  }
  assert.match(scan([{ file: 'src/card.css', text: '.card {\n  animation-duration: 1.6s;\n}' }])[0], /card\.css:2 raw duration or easing in animation-duration/)
  assert.match(scan([{ file: 'src/card.css', text: '.card { animation-delay: 320ms; }' }])[0], /animation-delay/)
})

test('a component that writes its own timing in an inline style or a scripted animation fails', () => {
  assert.match(scan([], [{ file: 'src/Card.tsx', text: "const style = { transition: 'opacity 180ms ease' }" }])[0], /Card\.tsx:1 raw duration or easing in an inline style/)
  assert.match(scan([], [{ file: 'src/Card.tsx', text: "\nnode.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' })" }])[0], /Card\.tsx:2 scripted animation/)
})

test('keyframes are defined once, used, known, and shared ones live in the shared sheet', () => {
  assert.match(scan([{ file: 'src/a.css', text: '@keyframes rise { from { opacity: 0; } }\n.a { animation: rise var(--motion) var(--ease); }' }]).join('\n'), /@keyframes rise is defined 2 times: src\/motion\.css, src\/a\.css/)
  const local = { file: 'src/a.css', text: '@keyframes wave { to { opacity: 0; } }\n.a { animation: wave var(--motion) var(--ease); }' }
  assert.deepEqual(scan([local]), [])
  assert.match(scan([local, { file: 'src/b.css', text: '.b { animation: wave var(--motion) var(--ease); }' }])[0], /@keyframes wave is used outside src\/a\.css: move it to motion\.css/)
  assert.match(scan([{ file: 'src/a.css', text: '@keyframes idle { to { opacity: 0; } }' }])[0], /@keyframes idle in src\/a\.css is used by no animation/)
  assert.match(scan([{ file: 'src/a.css', text: '.a { animation: gone var(--motion) var(--ease); }' }])[0], /src\/a\.css:1 animation gone has no @keyframes/)
})

test('a reduced-motion block outside the shared sheet may restyle but never cancels motion itself', () => {
  const hits = scan([{ file: 'src/a.css', text: '.a { transition: opacity var(--motion) var(--ease); }\n@media (prefers-reduced-motion: reduce) {\n  .a { transition: none; }\n  .b { animation: none; opacity: 0.6; }\n}\n.c { transition: none; }' }])
  assert.equal(hits.length, 2)
  assert.match(hits[0], /a\.css:3 transition inside a reduced-motion block/)
  assert.match(hits[1], /a\.css:4 animation inside a reduced-motion block/)
})

test('the global reduced-motion rule must exist in the shared sheet and cancel both kinds for every element', () => {
  const without = (text) => scanMotion([tokens, { file: 'src/motion.css', text }])
  assert.match(without('.x { color: inherit; }')[0], /no global reduced-motion rule/)
  assert.match(without('@media (prefers-reduced-motion: reduce) { .spin { animation: none !important; transition: none !important; } }')[0], /no global reduced-motion rule/)
  assert.match(without('@media (prefers-reduced-motion: reduce) { * { animation: none !important; } }')[0], /no global reduced-motion rule/)
  assert.deepEqual(without(GLOBAL), [])
})

test('a script that waits on motion takes the wait from the shared helper and never asks for reduced motion itself', () => {
  const asks = "const wait = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 150"
  assert.match(scan([], [{ file: 'src/components/Drawer.tsx', text: asks }])[0], /Drawer\.tsx:1 a script reads reduced motion itself: take the wait from motionMs/)
  assert.deepEqual(scan([], [{ file: 'src/lib/motion.ts', text: asks }, { file: 'src/components/Drawer.tsx', text: "setTimeout(close, motionMs('--motion-slow'))" }]), [])
})

test('keyframes never change a size or a place in the layout, in any sheet and at any step', () => {
  for (const line of ['height: 0', 'max-width: 0; transform: scale(0.9)', 'opacity: 0; margin-right: calc(var(--edge, 0px) - 40px)', 'padding-block: 0', 'left: -20px', 'inset: 0 0 0 100%', 'grid-template-rows: 0fr', 'gap: 0', 'border-left-width: 0', 'font-size: 0']) for (const step of ['from', '40%', 'to']) {
    const hits = scan([{ file: 'src/a.css', text: `.a { animation: grow var(--motion) var(--ease); }\n@keyframes grow { ${step} { ${line}; } }` }])
    assert.equal(hits.length, 1, line)
    assert.match(hits[0], /a\.css:2 @keyframes grow changes a size or a place in the layout/)
  }
  assert.deepEqual(scan([{ file: 'src/a.css', text: '.a { width: 40px; margin: 0; animation: slide var(--motion) var(--ease); }\n@keyframes slide { from { opacity: 0; transform: translateX(var(--left)); background: var(--fill); } }' }]), [])
})

test('an element that changes its size never fades or moves in the same transition', () => {
  assert.match(scan([{ file: 'src/a.css', text: '.a { transition: block-size var(--motion) var(--ease), opacity var(--motion) var(--ease); }' }])[0], /changes its size and fades or moves on one element/)
  assert.deepEqual(scan([{ file: 'src/a.css', text: '.a { transition: width var(--motion) var(--ease); }\n.a > .inner { animation: rise var(--motion) var(--ease); transition: opacity var(--motion) var(--ease), transform var(--motion) var(--ease); }' }]), [])
})

test('a scripted wait or a scroll that repeats a motion token fails, and one that reads the token passes', () => {
  const fold = { file: 'src/Pane.tsx', text: 'const FOLD_MS = 160\nconst TOAST_EXIT_MS = 160\nsetTimeout(fold, FOLD_MS)\nsetTimeout(leave, TOAST_EXIT_MS)\nconst progress = (now - started) / 280' }
  const hits = scan([], [fold])
  assert.match(hits[0], /FOLD_MS repeats a motion token \(160ms\)/)
  assert.match(hits.join('\n'), /TOAST_EXIT_MS repeats a motion token/)
  assert.match(hits.join('\n'), /scripted scroll repeats a duration \(280ms\)/)
  assert.deepEqual(scan([], [{ file: 'src/Pane.tsx', text: "import { motionMs } from './motion.js'\nsetTimeout(fold, motionMs('--motion'))" }]), [])
})

test('index.html is scanned as a sheet and a script, and the page in this repo is clean', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { sheets, sources } = motionFiles(root)
  const page = 'apps/desktop/src/renderer/index.html'
  assert.ok(sheets.some(sheet => sheet.file === page))
  assert.ok(sources.some(source => source.file === page))
  assert.deepEqual(scanMotion(sheets, sources).filter(hit => hit.includes('index.html')), [])
  const dirty = sheets.map(sheet => sheet.file === page ? { ...sheet, text: sheet.text.replace('</style>', '.boot { transition: opacity 400ms ease; }\n</style>') } : sheet)
  assert.match(scanMotion(dirty, sources).join('\n'), /index\.html:\d+ raw duration or easing in transition/)
})

test('a page beside the sources is read like a sheet and a script, in its style block, its style attributes and its inline script', () => {
  const root = mkdtempSync(join(tmpdir(), 'motion-scan-'))
  const renderer = join(root, 'apps', 'desktop', 'src', 'renderer')
  mkdirSync(join(renderer, 'src', 'lib'), { recursive: true })
  writeFileSync(join(renderer, 'src', 'tokens.css'), tokens.text)
  writeFileSync(join(renderer, 'src', 'motion.css'), shared().text)
  writeFileSync(join(renderer, 'welcome.html'), '<style>\n.hero { animation: rise 2s var(--ease) infinite; }\n</style>\n<p style="transition: color 90ms ease-in">hi</p>\n<script>\nhero.animate([{ opacity: 0 }], { duration: 300 })\n</script>')
  const page = 'apps/desktop/src/renderer/welcome.html'
  try {
    const { sheets, sources } = motionFiles(root)
    assert.deepEqual(scanMotion(sheets, sources).map(hit => hit.split(': ')[0]), [`${page}:2 raw duration or easing in animation`, `${page}:4 raw duration or easing in transition`, `${page}:6 scripted animation with its own duration or easing`])
    writeFileSync(join(renderer, 'welcome.html'), '<style>\n.hero { animation: rise var(--motion-loop) var(--ease) infinite; }\n@media (prefers-reduced-motion: reduce) { .hero { opacity: 0.6; } }\n</style>\n<p class="hero">hi</p>')
    const clean = motionFiles(root)
    assert.deepEqual(scanMotion(clean.sheets, clean.sources), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('what a turn draws animates once only under an arrival or a motion mark, however deep the component sits', () => {
  const sources = [
    { file: 'src/components/BotMessages.tsx', text: "import { Ticker } from './Ticker.js'\nexport const Turns = () => <div className=\"reply\"><Ticker /></div>" },
    { file: 'src/components/Ticker.tsx', text: "export const Ticker = () => <span className={`ticker-word`}><i className=\"ticker-pulse\" /></span>" },
    { file: 'src/components/Drawer.tsx', text: 'export const Drawer = () => <aside className="drawer" />' },
  ]
  const room = (text) => scan([{ file: 'src/room.css', text }], sources).map(hit => hit.split(' runs once')[0])
  assert.deepEqual(room('.ticker-word { animation: rise var(--motion) var(--ease); }\n.harbor > .reply { animation: rise var(--motion-slow) var(--ease) both; }'), ['src/room.css:1 animation on .ticker-word', 'src/room.css:2 animation on .harbor > .reply'])
  assert.deepEqual(room(".arrived > :is(.reply, .ticker-word) { animation: rise var(--motion) var(--ease); }\n.ticker-word[data-motion='swap'] { animation: rise var(--motion) var(--ease); }\n.ticker-pulse { animation: rise var(--motion-loop) var(--ease) infinite; }\n.drawer { animation: rise var(--motion) var(--ease); }\n.reply { animation: none; transition: opacity var(--motion) var(--ease); }"), [])
})

test('what enters under an arrival is never drawn between the thread\'s own tags, where nothing marks it', () => {
  const sheet = { file: 'src/room.css', text: '.arrived > :is(.reply, .footnote) { animation: rise var(--motion) var(--ease); }' }
  const thread = { file: 'src/components/BotMessages.tsx', text: 'export const BotMessages = ({ foot, children }) => <><div className="reply" />{foot}{children}</>' }
  const view = (text) => scan([sheet], [thread, { file: 'src/views/Quay.tsx', text }]).map(hit => hit.split(' is drawn')[0])
  assert.deepEqual(view('const Quay = () => <BotMessages scope="quay">\n  <Dock />\n  {late && <p className="footnote wide">late</p>}\n</BotMessages>'), ['src/views/Quay.tsx:3 .footnote'])
  assert.deepEqual(view('const late = <p className="footnote">late</p>\nconst Quay = () => <BotMessages scope="quay" foot={late}>\n  <Dock className="footnote-box" />\n</BotMessages>'), [])
})

test('a card a room draws between the thread\'s tags animates once only under a mark, through every component it is made of', () => {
  const sources = [
    { file: 'src/components/BotMessages.tsx', text: 'export const BotMessages = ({ children }) => <><div className="reply" />{children}</>' },
    { file: 'src/views/Wharf.tsx', text: "import { Ledger } from '../components/Ledger.js'\nimport { Awning } from '../components/Awning.js'\nimport { useTide } from '../tide.js'\nconst Wharf = () => <><Awning /><BotMessages scope=\"wharf\">\n  <Ledger />\n</BotMessages></>" },
    { file: 'src/components/Ledger.tsx', text: "import { Slip } from './Slip.js'\nexport const Ledger = () => <div className=\"ledger\"><Slip /></div>" },
    { file: 'src/components/Slip.tsx', text: 'export const Slip = ({ fresh }) => <section className="slip" data-motion={fresh ? \'enter\' : undefined} />' },
    { file: 'src/components/Awning.tsx', text: 'export const Awning = () => <aside className="awning" />' },
    { file: 'src/tide.tsx', text: 'export const useTide = () => "swell"' },
  ]
  const room = (text) => scan([{ file: 'src/cards.css', text }], sources).map(hit => hit.split(' runs once')[0])
  assert.deepEqual(room('.slip { animation: rise var(--motion) var(--ease); }\n.ledger { animation: rise var(--motion) var(--ease) both; }'), ['src/cards.css:1 animation on .slip', 'src/cards.css:2 animation on .ledger'])
  assert.deepEqual(room(".slip[data-motion='enter'] { animation: rise var(--motion) var(--ease); }\n.awning { animation: rise var(--motion) var(--ease); }\n.swell { animation: rise var(--motion) var(--ease); }\n.awning.slip .knot { animation: rise var(--motion) var(--ease); }"), [])
})
