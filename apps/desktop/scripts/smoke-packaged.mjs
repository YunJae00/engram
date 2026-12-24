import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const dist = resolve(scriptDir, '../dist')
const version = JSON.parse(readFileSync(resolve(scriptDir, '../package.json'), 'utf8')).version
const windows = process.platform === 'win32'

const filesUnder = (root) => readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => relative(root, join(entry.parentPath, entry.name)))
const sizeOf = (file) => { try { return statSync(file).size } catch { return -1 } }

function install(home) {
  if (!windows) {
    execFileSync('ditto', ['-x', '-k', join(dist, `Openus-${version}-${process.arch === 'arm64' ? 'arm64' : 'x64'}.zip`), home], { stdio: 'inherit' })
    return join(home, 'Openus.app/Contents/MacOS/Openus')
  }
  execFileSync(join(dist, `Openus-Setup-${version}.exe`), ['/S', `/D=${home}`], { stdio: 'inherit', windowsVerbatimArguments: true })
  const built = join(dist, 'win-unpacked')
  const lost = filesUnder(built).filter(file => sizeOf(join(home, file)) !== sizeOf(join(built, file)))
  assert.deepEqual(lost, [], 'the installer did not put these built files on disk')
  return join(home, 'Openus.exe')
}

async function inApp(executablePath, root, check) {
  const app = await _electron.launch({
    executablePath, args: ['--no-sandbox'], timeout: 180000,
    env: { ...process.env, ENGRAM_USERDATA: join(root, 'profile'), ENGRAM_VAULT: join(root, 'vault'), ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_INDEX_NOW: '1' },
  })
  try {
    const page = await app.firstWindow({ timeout: 120000 })
    await page.getByTestId('list-window').waitFor({ timeout: 120000 })
    return await check(app, page)
  } finally { await app.close() }
}

async function semanticIndex(root) {
  const index = join(root, 'vault/workspace/.engram/vectors.json')
  const until = Date.now() + 180000
  let metadata
  while (Date.now() < until) {
    try { metadata = JSON.parse(await readFile(index, 'utf8')) } catch { metadata = undefined }
    if (metadata?.dim && metadata?.model) break
    await new Promise(done => setTimeout(done, 500))
  }
  assert.equal(metadata?.dim, 1024)
  assert.equal(metadata?.model, 'Xenova/bge-m3')
  return metadata
}

async function desktopHelper(app) {
  const resources = await app.evaluate(() => process.resourcesPath)
  const helper = join(resources, 'bin', 'desktop', windows ? 'EngramDesktop.exe' : 'EngramDesktop')
  const said = await new Promise((done, fail) => execFile(helper, ['--self-test'], { timeout: 30000 }, (error, stdout) => error ? fail(error) : done(stdout)))
  assert.match(String(said), /passed/i)
}

async function opensPage(page) {
  let read
  const server = createServer((request, response) => {
    read = new URL(request.url, 'http://local').searchParams.get('title') ?? read
    response.setHeader('content-type', 'text/html')
    response.end('<title>packaged page</title><script>fetch("/?title=" + encodeURIComponent(document.title))</script>')
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  try {
    await page.evaluate(url => globalThis.engram.agentGo(url, 'browser'), `http://127.0.0.1:${server.address().port}/`)
    const until = Date.now() + 30000
    while (!read && Date.now() < until) await new Promise(done => setTimeout(done, 200))
    assert.equal(read, 'packaged page')
    return await page.evaluate(() => globalThis.engram.nativeEnabled())
  } finally { server.close() }
}

async function main() {
  const repo = resolve(scriptDir, '../../..')
  await mkdir(join(repo, 'tmp'), { recursive: true })
  const root = await mkdtemp(join(repo, 'tmp', 'packaged-smoke-'))
  const executable = install(join(root, 'app'))
  const embedded = await inApp(executable, join(root, 'first'), async (app, page) => {
    const metadata = await semanticIndex(join(root, 'first'))
    await desktopHelper(app)
    const native = await opensPage(page)
    assert.equal(native, windows, 'the page did not open in the browser this platform ships')
    return { dimensions: metadata.dim, model: metadata.model }
  })
  if (windows) {
    const host = join(dirname(executable), 'resources/bin/browser/EngramBrowser.exe')
    renameSync(host, `${host}.away`)
    assert.equal(await inApp(executable, join(root, 'second'), (_app, page) => opensPage(page)), false, 'without its host the app still claimed the embedded browser')
  }
  console.log(JSON.stringify({ root, version, ...embedded, installedFiles: 'complete', desktopHelper: 'passed', pageOpenedAndRead: 'passed', ...(windows ? { pageWithoutHost: 'passed' } : {}) }))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
