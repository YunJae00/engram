import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const TMP = join(ROOT, 'tmp')
const SHOTS = join(TMP, 'visual', 'rd-character-release-assets-r2a')
const DESKTOP = fileURLToPath(new URL('../', import.meta.url))
const CATALOG = join(DESKTOP, 'build', 'Engram.xcassets', 'AppIcon.appiconset')
const OLD_FACE = /bean-tilt|cashew|squircle|08-knob|hourglass|16-diamond|@opt/

let app: ElectronApplication | undefined
const dirs: string[] = []

test.afterEach(async () => {
  await closeTestApp(app)
  app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test('no character masters ship and the app icon is two speech bubbles', async () => {
  await mkdir(SHOTS, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-chars-')), profile = await mkdtemp(join(TMP, 'e2e-chars-profile-'))
  dirs.push(vault, profile)
  expect(existsSync(join(DESKTOP, 'src/renderer/src/assets/engram-chars'))).toBe(false)
  const shipped = await readdir(join(DESKTOP, 'out', 'renderer'), { recursive: true })
  expect(shipped.length).toBeGreaterThan(0)
  expect(shipped.filter(file => OLD_FACE.test(file))).toEqual([])

  app = await electron.launch({ args: [join(DESKTOP, 'out', 'main', 'index.js'), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
    ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const page = await listWindow(app)
  await expect(page.getByTestId('list-window')).toBeVisible()

  const b64 = async (file: string) => (await readFile(file)).toString('base64')
  const files = ['icon_16x16.png', 'icon_16x16@2x.png', 'icon_32x32@2x.png', 'icon_128x128.png', 'icon_256x256.png']
  const result = await page.evaluate(async ({ icon, catalog }) => {
    const bitmap = (data: string) => createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: 'image/png' }), { premultiplyAlpha: 'none' })
    const pixels = (img: ImageBitmap) => {
      const c = new OffscreenCanvas(img.width, img.height), ctx = c.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      return ctx.getImageData(0, 0, img.width, img.height, { colorSpace: 'srgb' }).data
    }
    const at = (d: Uint8ClampedArray, i: number) => d[i] ?? 0
    const lum = (d: Uint8ClampedArray, i: number) => at(d, i) * 0.299 + at(d, i + 1) * 0.587 + at(d, i + 2) * 0.114
    const measure = (img: ImageBitmap) => {
      const d = pixels(img), W = img.width
      const back = { n: 0, x: 0, y: 0 }, front = { n: 0, x: 0, y: 0 }
      for (let i = 0; i < d.length; i += 4) {
        if (at(d, i + 3) !== 255) continue
        const kind = at(d, i + 2) >= 160 && at(d, i + 2) - at(d, i) >= 80 ? back : lum(d, i) >= 220 ? front : undefined
        if (kind) { kind.n++; kind.x += (i / 4 % W) / W; kind.y += Math.floor(i / 4 / W) / W }
      }
      for (const kind of [back, front]) { kind.x /= kind.n || 1; kind.y /= kind.n || 1 }
      const side = (Math.floor(W / 2) * W + 1) * 4
      return { W, corner: at(d, 3), sideAlpha: at(d, side + 3), sideLum: lum(d, side), back, front }
    }
    const board = document.createElement('canvas')
    board.width = (catalog.length + 1) * 160; board.height = 160
    board.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;background:#F6F3EE'
    document.body.append(board)
    const ctx = board.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    ctx.fillStyle = '#F6F3EE'; ctx.fillRect(0, 0, board.width, board.height)
    const iconImg = await bitmap(icon)
    ctx.drawImage(iconImg, 8, 8, 144, 144)
    const sets = []
    for (const [k, data] of catalog.entries()) {
      const img = await bitmap(data)
      ctx.drawImage(img, (k + 1) * 160 + 8, 8, 144, 144)
      sets.push(measure(img))
    }
    return { icon: measure(iconImg), sets }
  }, { icon: await b64(join(DESKTOP, 'build', 'icon.png')), catalog: await Promise.all(files.map(file => b64(join(CATALOG, file)))) })

  expect(result.icon.W).toBe(512)
  expect(result.icon.sideAlpha).toBe(255)
  expect(result.icon.sideLum).toBeLessThan(40)
  expect(result.icon.back.n).toBeGreaterThanOrEqual(512 * 512 * 0.08)
  expect(result.icon.front.n).toBeGreaterThanOrEqual(512 * 512 * 0.12)
  for (const [k, set] of [result.icon, ...result.sets].entries()) {
    const name = k ? files[k - 1] : 'icon.png'
    expect(set.corner, `${name} transparent margin`).toBe(0)
    expect(set.back.n, `${name} blue back bubble`).toBeGreaterThanOrEqual(3)
    expect(set.front.n, `${name} white front bubble`).toBeGreaterThanOrEqual(3)
    expect(set.back.x, `${name} back bubble sits left`).toBeLessThan(set.front.x)
    expect(set.back.y, `${name} back bubble sits higher`).toBeLessThan(set.front.y)
  }
  await page.locator('canvas').last().screenshot({ path: join(SHOTS, 'side-by-side.png') })
})
