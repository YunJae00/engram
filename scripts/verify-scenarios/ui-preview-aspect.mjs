import { pngFrame, sendAppFrames } from './lib/frame-fixture.mjs'
import { makeBot, settle, showRoom, sized } from './lib/rooms.mjs'

const FRAMES = [
  { name: 'portrait', width: 420, height: 760 },
  { name: 'landscape', width: 1280, height: 800 },
  { name: 'very tall', width: 300, height: 1400 },
]

export async function run(page, { app, expect }) {
  const bot = await makeBot(page, 'Frame fitter')
  const room = await showRoom(page, expect, bot)
  const panel = room.getByTestId('work-panel')
  const card = panel.getByTestId('preview-card')
  const evidence = []
  for (const size of FRAMES) {
    const frame = pngFrame(size)
    await sendAppFrames(app, `bot-${bot}`, [size.name], frame)
    for (const [width, mode] of [[1440, 'docked'], [1000, 'sheet']]) {
      await sized(app, page, width, 900)
      if (mode === 'sheet' && size === FRAMES[0]) await room.getByTestId('work-chip').click()
      await expect(panel).toHaveAttribute('data-mode', mode)
      await expect.poll(() => card.locator('.preview-card-stage img').evaluate(image => [image.naturalWidth, image.naturalHeight])).toEqual([frame.width, frame.height])
      for (const theme of ['light', 'dark']) {
        await page.evaluate(async value => globalThis.engram.settingsSet({ ...await globalThis.engram.settingsGet(), theme: value }), theme)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await settle(page)
        const seen = await panel.evaluate(node => {
          const box = one => one.getBoundingClientRect()
          const stage = box(node.querySelector('.preview-card-stage')), image = box(node.querySelector('.preview-card-stage img')), own = box(node), caption = box(node.querySelector('.preview-card-caption'))
          return { ratio: stage.width / stage.height, stageHeight: Math.round(stage.height), stageWidth: Math.round(stage.width), panelWidth: Math.round(own.width), fills: Math.abs(image.width - stage.width) < 1 && Math.abs(image.height - stage.height) < 1, captionUnder: caption.top >= stage.bottom, inPanel: stage.left >= own.left && stage.right <= own.right + 1, inWindow: stage.bottom <= globalThis.innerHeight, windowHeight: globalThis.innerHeight }
        })
        evidence.push({ frame: size.name, width, theme, mode, ...seen, ratioOff: Math.abs(seen.ratio - frame.width / frame.height) })
      }
    }
  }
  const good = one => one.ratioOff < 0.03 && one.fills && one.captionUnder && one.inPanel && one.inWindow && one.stageHeight <= Math.min(640, one.windowHeight * 0.7) + 1 && one.stageWidth <= one.panelWidth
  const tall = evidence.filter(one => one.frame === 'very tall'), wide = evidence.filter(one => one.frame === 'landscape')
  const narrower = tall.every(one => one.stageWidth < wide.find(other => other.width === one.width && other.theme === one.theme).stageWidth)
  return { ok: evidence.length === 12 && evidence.every(good) && narrower, evidence: evidence.map(one => `${one.frame} ${one.mode} ${one.theme}: stage ${one.stageWidth}x${one.stageHeight} in a ${one.panelWidth}px panel, ratio off by ${one.ratioOff.toFixed(3)}, fills ${one.fills}`) }
}
