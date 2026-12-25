import { writeJsonFile, createPidLedger, engineCwd, isFriendLink, joinTeam, loadBots, killAllEngineChildrenSync, LINK_SCHEMES, loadAbsorbState, normalizeCapture, reclassifyImported, runImport, setSpawnObserver, sweepStaleEnginePids } from 'core'
import { app, BrowserWindow, crashReporter, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, screen, session, shell, type WebContents } from 'electron'
import { rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { NoteDto, OnboardPayload } from '../shared/types.js'
import { registerSettingsIpc, setBrainChoiceHook } from './config-ipc.js'
import { allowNavigation, isAllowedExternalUrl, RENDERER_CSP } from './security.js'
import { detectApiKeyEnv } from './installer.js'
import { abortAllChat, broadcast, drainAbsorbQueue, friendLinkOpened, greetNew, registerEngineIpc, registerIpc, revalidateEngines, runPipelineAsync, scheduleAutoTidy, startEngineWatch, toDto, uiLang } from './ipc.js'
import type { Voice } from './speech.js'
import { tIn } from '../renderer/src/i18n.js'
import { fixMacPath } from './macos-path.js'
import { watchNotes, type NotesWatchHandle } from './notes-watch.js'
import { loadSettings, updateSettings } from './settings.js'
import { semanticNotesChanged, startSemantic, stopSemantic, warmSemantic } from './semantic.js'
import { syncSessionContext } from './session-context.js'
import { agentBrowserRunning, closeAgentBrowser, initAgentBrowser, setAgentBrowser } from './agent-browser.js'
import { attachNativeLayout, nativePagesVisible } from './native-layout.js'
import { availableMemory } from './available-memory.js'
import { nativeBrowserEnabled, nativeBrowserRunning } from './native-browser.js'
import { closeCodexSessions, warmCodexCatalog } from './engine-codex.js'
import { autoImportSession } from './browser-import.js'
import { flog, initLog } from './flog.js'
import { heldWindow, liveWindow } from './held-window.js'
import { appendFileSync, mkdirSync } from 'node:fs'
import { quitGuard } from './quit-guard.js'
import { logResponsiveness, watchResponsiveness } from './performance-health.js'
import { keepWindowState, loadWindowState, MAIN_SIZE, placeWindow, ROOM_SIZE } from './window-state.js'
import { startActivityWatch, stopActivityWatch } from './activity-watch.js'
import { registerMemoryFabricIpc, startMemoryFabric } from './memory-fabric.js'
import { startKeeper, stopKeeper } from './keeper.js'
import { keepAppsOff } from './app-use.js'
import { stopStanding } from './standing.js'
import { closeClaudeSessions, installCloudEngines } from './engine-cloud.js'
import { runtimeProcessesRunning, stopRuntimeProcesses } from './process-client.js'
import { startSessionWatch, stopSessionWatch } from './session-watch.js'
import { registerTeamIpc, startAutoSync } from './team.js'
import { createTray, type TrayHandle } from './tray.js'
import { trayNoteOnce } from './tray-note.js'
import { appMenu } from './app-menu.js'
import { checkForUpdatesNow, installUpdateNow, startUpdater, updateStateNow } from './updater.js'
import { configuredVaultRoot, openVaultContext, resolveEngines, saveVaultRoot, type VaultContext } from './vault.js'
import { finishWorkspaceDeletion } from './workspaces.js'
import { closeDesktopAccess, desktopRestoring, setDesktopOwner } from './desktop-access.js'
import { allowDesktopCapture, registerDesktopIpc } from './desktop-ipc.js'
import { overlayPointer, showControlOverlay } from './desktop-overlay.js'
import { closeOfficeHost, primeOffice } from './office-host.js'
import { stopDesktopControl } from './desktop-control.js'
import { registerDevIpc } from './dev-ipc.js'
import { setSurface } from './arrivals.js'
import { BADGE_SIZE, setBadgeHost, taskbarBadge } from './unread-badge.js'
import { pillBounds } from './quick-bot.js'
import { onDesktopEscape } from './desktop-host.js'
import { finishAppReset, registerAppReset } from './app-reset.js'
import { mainRoomFocus, openRoom, roomWindows, setRoomShell } from './room-window.js'
import { mainFocus } from './away-summary.js'
import { verifySetupConnection } from './setup-connection.js'
import { aiSelection } from './ai-selection.js'
import { activeAccountProfile } from './account-profiles.js'
import { recordStalls } from './stall-recorder.js'
import { markFirstSetup, setupRoot } from './first-setup.js'
import { friendLoopback } from './friend-window.js'
import { userDataPath, walkFolder } from './user-data.js'
import { themeQuery } from '../shared/theme.js'
import { GROUND, TITLE_HEIGHT, titleBarColors } from './title-bar.js'

app.setPath('userData', userDataPath(app.getPath('appData'), process.env['ENGRAM_USERDATA']))
initLog(join(app.getPath('userData'), 'logs'))
initAgentBrowser({ profileDir: join(app.getPath('userData'), 'agent-browser-profile'), downloads: app.getPath('downloads'), freeMemory: availableMemory, importSession: autoImportSession, pagesShown: nativePagesVisible, walk: () => walkFolder(app.getPath('appData'), process.env['ENGRAM_USERDATA']) })

if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId('dev.engram.app')

const singleInstance = !app.isPackaged || app.requestSingleInstanceLock()
const linkIn = (args: readonly string[]): string | undefined => args.find(isFriendLink)
if (!singleInstance) {
  app.quit()
} else {
  if (app.isPackaged) for (const scheme of LINK_SCHEMES) app.setAsDefaultProtocolClient(scheme)
  app.on('open-url', (event, url) => { event.preventDefault(); surfaceMain(); friendLinkOpened(url) })
  app.on('second-instance', (_event, argv) => { surfaceMain(); const link = linkIn(argv); if (link) friendLinkOpened(link) })
  const launched = linkIn(process.argv)
  if (launched) friendLinkOpened(launched)
}

function surfaceMain(): void {
  const win = mainWin.get()
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}
setSurface(room => {
  if (roomWindows().includes(room)) void openRoom(room).catch(error => flog('room', error))
  else { surfaceMain(); broadcast({ type: 'room:pick', room }) }
})

if (process.env['ENGRAM_HIDDEN'] !== '1') setBadgeHost({
  setCount: total => {
    if (process.platform !== 'win32') { app.setBadgeCount(total); return }
    void uiLang().then(lang => taskbarBadge(liveWindow(mainWin.get()), total, pixels => nativeImage.createFromBitmap(pixels, { width: BADGE_SIZE, height: BADGE_SIZE }), count => tIn(lang, 'badge.unread', { count })))
  },
  flash: () => { const win = mainWin.get(); if (process.platform === 'win32' && win) { win.once('focus', () => liveWindow(win)?.flashFrame(false)); win.flashFrame(true) } },
  focused: () => !!mainWin.get()?.isFocused(),
})

fixMacPath()

if (process.env['ENGRAM_HIDDEN'] !== '1') {
  process.on('uncaughtException', (err) => {
    console.error('uncaughtException (kept alive):', err)
    flog('uncaughtException', err)
  })
  process.on('unhandledRejection', (reason) => {
    console.error('unhandledRejection (kept alive):', reason)
    flog('unhandledRejection', reason)
  })
}

crashReporter.start({ uploadToServer: false })
app.on('render-process-gone', (_e, wc, details) => flog('render-process-gone', `${wc.getURL()} → ${details.reason} (${details.exitCode})`))
app.on('child-process-gone', (_e, details) => flog('child-process-gone', `${details.type}/${details.name ?? ''} → ${details.reason} (${details.exitCode})`))

if (process.env['ENGRAM_DISABLE_GPU'] === '1') {
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('disable-gpu')
  app.commandLine.appendSwitch('disable-gpu-compositing')
}

const isDev = !!process.env['ELECTRON_RENDERER_URL']
const isHidden = process.env['ENGRAM_HIDDEN'] === '1'
if (isHidden) for (const off of ['disable-renderer-backgrounding', 'disable-backgrounding-occluded-windows']) app.commandLine.appendSwitch(off)
if (friendLoopback()) app.commandLine.appendSwitch('allow-loopback-in-peer-connection')

const mainWin = heldWindow<BrowserWindow>()
let noteStall: (ms: number) => void = () => undefined
const pillWin = heldWindow<BrowserWindow>()
let pillOpening = false
let pillAnchor: Electron.Rectangle | null = null
let voice: Voice | undefined
let shortcutTaken = false
let tray: TrayHandle | null = null
let updateReadyVersion: string | null = null
let quitting = false
let vaultFailed = false
let enginesDetected = false
const watchers: NotesWatchHandle[] = []

const VOICE_SHORTCUT = 'CommandOrControl+Shift+Space'

async function loadRenderer(win: BrowserWindow, hash?: string): Promise<void> {
  const query = themeQuery(nativeTheme.shouldUseDarkColors)
  if (isDev) await win.loadURL(process.env['ELECTRON_RENDERER_URL']! + `?${new URLSearchParams(query)}${hash ? `#${hash}` : ''}`)
  else await win.loadFile(join(import.meta.dirname, '../renderer/index.html'), { query, ...(hash ? { hash } : {}) })
}

const webPreferences = {
  preload: join(import.meta.dirname, '../preload/index.mjs'),
  contextIsolation: true,
  nodeIntegration: false,
  backgroundThrottling: !isHidden,
  sandbox: false,
  webviewTag: false,
  allowRunningInsecureContent: false,
  webSecurity: true,
}

function hardenWebContents(contents: WebContents): void {
  const deny = (event: { preventDefault: () => void }, url: string): void => {
    if (!allowNavigation(url, process.env['ELECTRON_RENDERER_URL'])) {
      console.error('blocked navigation to', url)
      event.preventDefault()
    }
  }
  contents.on('will-navigate', (event, url) => deny(event, url))
  contents.on('will-redirect', (event, url) => deny(event, url))
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) void shell.openExternal(url)
    else console.error('blocked window.open to', url)
    return { action: 'deny' }
  })
}

function appGround(): string {
  return nativeTheme.shouldUseDarkColors ? GROUND.dark : GROUND.light
}

const dimmedBy = new Map<number, number>()
const onList = new Set<number>()
function paintTitleBar(win: BrowserWindow): void {
  if (process.platform === 'darwin' || win.isDestroyed()) return
  try { win.setTitleBarOverlay({ ...titleBarColors(nativeTheme.shouldUseDarkColors, (dimmedBy.get(win.webContents.id) ?? 0) > 0, onList.has(win.webContents.id)), height: TITLE_HEIGHT }) } catch { }
}

function windowFrame(): Partial<Electron.BrowserWindowConstructorOptions> {
  return process.platform === 'darwin'
    ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 16 } }
    : { titleBarStyle: 'hidden', titleBarOverlay: { ...titleBarColors(nativeTheme.shouldUseDarkColors, false, false), height: TITLE_HEIGHT } }
}

const FRAME_ATTEMPT = () => join(app.getPath('userData'), 'window-frame-attempt')
const FRAME_RETRY_MS = 12 * 60 * 60 * 1000

function ownTitleBarIsSafe(): boolean {
  if (process.env['ENGRAM_SYSTEM_FRAME'] === '1') return false
  if (process.platform !== 'win32' && process.platform !== 'darwin') return false
  try {
    const left = statSync(FRAME_ATTEMPT())
    if (Date.now() - left.mtimeMs < FRAME_RETRY_MS) {
      console.warn('[engram] last launch hung drawing its own title bar — using the system frame')
      return false
    }
  } catch {
  }
  return true
}

async function createMainWindow(hash?: string): Promise<void> {
  const framelessOk = ownTitleBarIsSafe()
  if (framelessOk) {
    try {
      writeFileSync(FRAME_ATTEMPT(), '')
    } catch {
    }
  }
  const win = new BrowserWindow({
    ...MAIN_SIZE,
    minWidth: 320,
    minHeight: 480,
    show: false,
    title: 'Openus',
    backgroundColor: appGround(),
    ...(framelessOk ? windowFrame() : {}),
    webPreferences,
  })
  mainWin.set(win)
  attachNativeLayout(win)
  setDesktopOwner(win)
  try {
    rmSync(FRAME_ATTEMPT(), { force: true })
  } catch {
  }
  if (!isHidden) {
    placeWindow(win, await loadWindowState('main-window'))
    keepWindowState(win, 'main-window')
    win.once('ready-to-show', () => {
      if (!quitting && !win.isDestroyed()) win.show()
    })
  }
  hardenWebContents(win.webContents)
  nativeTheme.on('updated', () => {
    for (const one of BrowserWindow.getAllWindows()) {
      if (one.isDestroyed() || one === pillWin.get()) continue
      one.setBackgroundColor(appGround())
      paintTitleBar(one)
    }
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('renderer gone:', details.reason)
    if (details.reason !== 'clean-exit' && !quitting && !win.isDestroyed()) {
      void loadRenderer(win)
    }
  })
  win.webContents.on('unresponsive', () => {
    stopDesktopControl('Openus stopped responding. Computer control was stopped.')
    logResponsiveness('renderer-unresponsive')
  })
  win.webContents.on('responsive', () => logResponsiveness('renderer-responsive'))
  noteStall = recordStalls(win.webContents)
  win.on('enter-full-screen', () => broadcast({ type: 'window:fullscreen', value: true }))
  const focused = (value: boolean) => { broadcast({ type: 'window:focus', value }); mainFocus(value); mainRoomFocus(value) }
  win.on('focus', () => focused(true)).on('blur', () => focused(false))
  win.webContents.on('did-finish-load', () => focused(win.isFocused() ?? false))
  win.on('leave-full-screen', () => broadcast({ type: 'window:fullscreen', value: false }))
  win.on('close', (event) => {
    stopDesktopControl('Openus was closed.')
    abortAllChat('panel')
    if (!quitting && !isHidden) {
      event.preventDefault()
      win.hide()
      if (tray) void trayNoteOnce(() => uiLang().then(lang => ({ title: tIn(lang, 'tray.tip'), body: tIn(lang, 'tray.note') }))).catch(error => flog('tray-note', error))
    }
  })
  await loadRenderer(win, hash)
}

function showMainWindow(): void {
  const win = mainWin.get()
  if (!win) return
  win.show()
  win.focus()
}

function closeVoicePill(): void {
  pillWin.get()?.hide()
  voice?.close()
}

async function toggleVoicePill(): Promise<void> {
  if (pillOpening) return
  let win = pillWin.get()
  if (win?.isVisible()) { closeVoicePill(); return }
  const point = screen.getCursorScreenPoint()
  const bounds = pillAnchor = pillBounds(screen.getDisplayNearestPoint(point).workArea)
  if (!win) {
    pillOpening = true
    const made = win = new BrowserWindow({
      ...bounds,
      frame: ownTitleBarIsSafe() ? false : true,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      transparent: ownTitleBarIsSafe(),
      hasShadow: false,
      backgroundColor: '#00000000',
      webPreferences,
    })
    pillWin.set(made)
    hardenWebContents(made.webContents)
    made.on('blur', () => { if (!made.isDestroyed() && !voice?.held()) closeVoicePill() })
    try { await loadRenderer(made, 'voice') }
    catch (error) {
      if (!made.isDestroyed()) made.destroy()
      flog('voice-pill', error)
      return
    } finally { pillOpening = false }
  }
  win.setBounds(bounds)
  win.showInactive()
  void voice?.open().catch(error => flog('voice-pill', error))
}

async function startResidency(ctx: VaultContext): Promise<void> {
  const settings = await loadSettings()

  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: settings.autoStart })

  if (!isHidden) {
    try {
      tray = createTray({
        onOpen: showMainWindow,
        onVoice: () => void toggleVoicePill(),
        onQuit: () => {
          quitting = true
          app.quit()
        },
        onInstallUpdate: () => {
          void installUpdateNow(() => { quitting = true })
        },
      }, await uiLang().then(lang => (key, vars) => tIn(lang, key, vars)))
      if (updateReadyVersion !== null) tray.setUpdateReady(updateReadyVersion)
    } catch (err) {
      console.error('tray unavailable:', err)
    }
    try {
      shortcutTaken = !globalShortcut.register(VOICE_SHORTCUT, () => void toggleVoicePill())
      if (shortcutTaken) console.error(`global shortcut ${VOICE_SHORTCUT} is taken by another app`)
    } catch (err) {
      console.error('global shortcut registration failed:', err)
    }
  }

  watchers.push(
    watchNotes(ctx.paths.notes, async (events) => {
      const upserts: NoteDto[] = []
      const removed: string[] = []
      for (const { event, path } of events) {
        const delta = await ctx.store.applyFile(event, path)
        for (const note of delta.upserts) upserts.push(toDto(note))
        for (const id of delta.removed) removed.push(id)
      }
      if (upserts.length > 0 || removed.length > 0) {
        broadcast({ type: 'notes:delta', upserts, removed })
        semanticNotesChanged()
      }
    }),
  )

  watchers.push(
    watchNotes(ctx.paths.inbox, (events) => {
      broadcast({ type: 'vault:changed' })
      if (events.some((e) => e.event !== 'unlink')) scheduleAutoTidy(ctx)
    }),
  )

  startAutoSync(ctx, settings.teamSync === 'auto' && !isHidden)
}

function registerBaseIpc(): void {
  let roomSize = ROOM_SIZE
  if (!isHidden) void loadWindowState('room-window').then(state => { if (state.bounds) roomSize = { width: state.bounds.width, height: state.bounds.height } })
  setRoomShell({
    make: () => {
      const win = new BrowserWindow({ ...roomSize, minWidth: 340, minHeight: 420, show: false, title: 'Openus', backgroundColor: appGround(), ...(ownTitleBarIsSafe() ? windowFrame() : {}), webPreferences })
      hardenWebContents(win.webContents)
      attachNativeLayout(win)
      if (!isHidden) keepWindowState(win, 'room-window', state => { if (state.bounds) roomSize = { width: state.bounds.width, height: state.bounds.height } })
      return win
    },
    load: loadRenderer,
    hidden: isHidden,
  })
  registerAppReset(() => mainWin.get() ?? null, () => { quitting = true; app.relaunch(); app.quit() })
  ipcMain.handle('voice:toggle', () => toggleVoicePill())
  ipcMain.handle('voice:shortcutTaken', () => shortcutTaken)
  ipcMain.handle('settings:open', () => { surfaceMain(); broadcast({ type: 'brain:setup' }) })
  ipcMain.handle('voice:layout', (event, requested: unknown) => {
    const win = pillWin.get()
    if (!win || event.sender.id !== win.webContents.id || !pillAnchor || typeof requested !== 'number' || !Number.isFinite(requested)) return
    win.setBounds({ ...pillAnchor, height: Math.min(Math.max(72, Math.round(requested)), 420, screen.getDisplayMatching(pillAnchor).workArea.height - 24) })
  })
  ipcMain.on('voice:close', event => { if (event.sender.id === pillWin.get()?.webContents.id) closeVoicePill() })
  const escapePill = (): void => { if (voice?.escape() && pillWin.get()?.isVisible()) closeVoicePill() }
  ipcMain.on('voice:escape', event => { if (event.sender.id === pillWin.get()?.webContents.id) escapePill() })
  onDesktopEscape(escapePill)
  ipcMain.on('window:dim', (event, on: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender), id = event.sender.id
    if (!win || typeof on !== 'boolean') return
    dimmedBy.set(id, Math.max(0, (dimmedBy.get(id) ?? 0) + (on ? 1 : -1)))
    paintTitleBar(win)
  })
  ipcMain.on('window:onList', (event, on: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || typeof on !== 'boolean') return
    if (on) onList.add(event.sender.id)
    else onList.delete(event.sender.id)
    paintTitleBar(win)
  })
  ipcMain.on('ui:longtask', (_e, ms: unknown) => { if (typeof ms === 'number' && ms >= 200) { flog('renderer-longtask', `${Math.round(ms)}ms`); noteStall(ms) } })

  ipcMain.handle('update:install', () => {
    return installUpdateNow(() => { quitting = true })
  })

  ipcMain.handle('update:check', () => checkForUpdatesNow())

  ipcMain.handle('update:state', () => updateStateNow())

  ipcMain.handle('vault:isReady', () => booted)

  ipcMain.handle('engines:isDetected', () => enginesDetected)

  ipcMain.handle('vault:revealRoot', (_e, root: string) => {
    void shell.openPath(root)
  })
  ipcMain.handle('app:relaunch', () => {
    quitting = true
    app.relaunch()
    app.quit()
  })

  ipcMain.handle('app:version', () => app.getVersion())

  registerSettingsIpc()
  registerDevIpc()

  ipcMain.handle('onboard:complete', async (_e, payload: OnboardPayload) => {
    const selection = aiSelection(await loadSettings(), 'filing')
    const profile = activeAccountProfile(selection.engine)
    const [engine] = await resolveEngines()
    if (!engine) throw new Error('Connect an AI and verify its connection before continuing.')
    const folder = join(app.getPath('userData'), 'tmp', 'connection-check')
    await mkdir(folder, { recursive: true })
    await verifySetupConnection(engine, engineCwd({ workspace: folder, privateDir: '' }))
    if (profile !== activeAccountProfile(selection.engine) || JSON.stringify(selection) !== JSON.stringify(aiSelection(await loadSettings(), 'filing'))) throw new Error('Your AI selection changed during the check. Try again.')
    if (typeof payload.personName !== 'string' || !payload.personName.trim() || payload.personName.trim().length > 40) throw new Error('Enter your name.')
    const root = await setupRoot(() => app.getPath('home'), app.getPath('userData'))
    if (payload.teamUrl) await joinTeam(root, payload.teamUrl)
    const ctx = await bootVault(root)
    await saveVaultRoot(root)
    await markFirstSetup(ctx)
    await updateSettings(settings => ({ ...settings, personName: payload.personName.trim() }))
    greetNew(ctx, (await loadBots(ctx.paths)).filter(bot => bot.primary).map(bot => bot.id), revalidateEngines(ctx))
    if (payload.importFolder) {
      await runImport(ctx.paths, payload.importFolder, {
        onProgress: (done, total) => broadcast({ type: 'import:progress', done, total }),
      })
    }
    if (payload.firstCapture) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      await writeFile(join(ctx.paths.inbox, `${stamp}-first-capture.md`), normalizeCapture(payload.firstCapture) + '\n')
      runPipelineAsync(ctx, 'librarian: first capture')
    }
    const win = mainWin.get()
    if (win) await loadRenderer(win)
    if (detectApiKeyEnv().length > 0) console.warn('API key env vars detected — subscription CLIs will be billed via API!')
  })
}

let booted = false
async function runImportTypeMigration(ctx: VaultContext): Promise<void> {
  const marker = join(ctx.paths.cache, 'migrations.json')
  let flags: Record<string, boolean> = {}
  try {
    flags = JSON.parse(await readFile(marker, 'utf8')) as Record<string, boolean>
  } catch {
  }
  if (flags['importedTypeInference']) return
  try {
    const changed = await reclassifyImported(ctx.paths)
    await writeJsonFile(marker, { ...flags, importedTypeInference: true })
    if (changed > 0) broadcast({ type: 'vault:changed' })
  } catch (err) {
    console.error('import-type migration failed (non-fatal):', err)
  }
}

async function bootVault(root: string): Promise<VaultContext> {
  const ctx = await openVaultContext(root)
  if (!booted) {
    booted = true
    voice = registerIpc(ctx)
    registerTeamIpc(ctx)
    keepAppsOff()
    await startResidency(ctx).catch((err) => console.error('residency setup failed (non-fatal):', err))
    void revalidateEngines(ctx).then(() => {
      enginesDetected = true
      broadcast({ type: 'engines:detected' })
      void warmCodexCatalog(ctx.engines, ctx.paths.workspace).catch(error => flog('engine-codex', error))
    })
    setBrainChoiceHook(() => revalidateEngines(ctx, true))
    startEngineWatch(ctx)
    void syncSessionContext(ctx)
    void startSessionWatch(ctx)
    startKeeper(ctx)
    void startActivityWatch(ctx)
    powerMonitor.on('resume', () => {
      void revalidateEngines(ctx)
    })
    void runImportTypeMigration(ctx)
    void loadAbsorbState(ctx.paths).then((s) => {
      if (s.pending.length > 0) void drainAbsorbQueue(ctx)
    })
    startMemoryFabric(ctx)
    startSemantic(ctx)
  }
  return ctx
}

app.whenReady().then(async () => {
  if (!singleInstance) return
  if (!await finishAppReset()) { app.quit(); return }
  await finishWorkspaceDeletion()
  await (await import('./account-profiles.js')).initializeAccountProfiles(app.getPath('userData'))
  nativeTheme.themeSource = (await loadSettings()).theme
  watchResponsiveness()
  const enginePidLedger = join(app.getPath('userData'), 'engine-pids.json')
  const swept = sweepStaleEnginePids(enginePidLedger)
  setSpawnObserver(createPidLedger(enginePidLedger, swept))
  void swept.then(({ killed }) => {
    if (killed.length > 0) console.log(`[engram] reaped ${killed.length} engine orphan(s) from a previous run`)
  })
  if (process.platform === 'darwin') app.setAboutPanelOptions({ applicationName: 'Openus' })
  const menuLang = await uiLang()
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate(appMenu(key => tIn(menuLang, key))) : null)
  if (!isDev) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [RENDERER_CSP] },
      })
    })
  }
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => callback(allowDesktopCapture(wc, permission, details)))
  session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) => allowDesktopCapture(wc, permission, details))

  registerBaseIpc()
  registerDesktopIpc()
  void primeOffice()
  const preview = process.env['ENGRAM_OVERLAY_PREVIEW']
  if (preview && !app.isPackaged) setTimeout(() => {
    const engine = preview.startsWith('codex') ? 'codex' : 'claude'
    const paused = preview.endsWith('paused')
    showControlOverlay({ state: paused ? 'paused' : 'running', lane: 'bot-preview', name: 'Book1 - Excel', engine, engineLabel: engine === 'codex' ? 'ChatGPT' : 'Claude', ...(paused ? { resumable: true } : {}) })
    const { workArea } = screen.getPrimaryDisplay()
    const centre = { x: workArea.x + Math.round(workArea.width * 0.62), y: workArea.y + Math.round(workArea.height * 0.55) }
    let tick = 0
    const wander = setInterval(() => {
      const angle = (tick++ % 12) * (Math.PI / 6)
      overlayPointer({ x: centre.x + Math.round(Math.cos(angle) * 18), y: centre.y + Math.round(Math.sin(angle) * 18) }, tick % 6 === 0)
    }, 700)
    wander.unref()
  }, 1_500)
  powerMonitor.on('lock-screen', () => stopDesktopControl('The computer was locked.'))
  powerMonitor.on('suspend', () => stopDesktopControl('The computer is sleeping.'))
  registerEngineIpc()
  registerMemoryFabricIpc()
  installCloudEngines()
  startUpdater((state) => {
    const ready = state.state === 'ready' || state.state === 'available' ? state.version ?? null : null
    if (ready !== updateReadyVersion) tray?.setUpdateReady(ready ?? undefined)
    updateReadyVersion = ready
    broadcast({ type: 'update:changed', update: state })
  })
  warmSemantic()
  void loadSettings().then((settings) => {
    setAgentBrowser(settings.agentBrowser || null)
    if (!nativeBrowserEnabled()) void autoImportSession(settings.agentBrowser || null).catch(() => undefined)
  })
  const root = await configuredVaultRoot()
  if (root) {
    await createMainWindow()
    flog('boot', `window ready ${Math.round(process.uptime() * 1000)}ms after start`)
    try {
      await bootVault(root)
      broadcast({ type: 'vault:ready' })
    } catch (err) {
      flog('vault-open-failed', `${root}: ${err instanceof Error ? err.message : String(err)}`)
      vaultFailed = true
      broadcast({ type: 'vault:error', root })
    }
  } else {
    await createMainWindow('onboarding')
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createMainWindow()
    else showMainWindow()
  })
})

const markQuit = (step: string): void => {
  try {
    const dir = join(app.getPath('userData'), 'logs')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'quit.log'), `${new Date().toISOString()} ${step}\n`)
  } catch {}
}
const guardQuit = quitGuard(() => { markQuit('retrying shutdown'); app.quit() }, () => { markQuit('forcing shutdown'); app.exit(0) })
app.on('before-quit', (event) => {
  guardQuit()
  markQuit(`before-quit native=${nativeBrowserRunning()} runtime=${runtimeProcessesRunning()}`)
  flog('quit', `before-quit native=${nativeBrowserRunning()} runtime=${runtimeProcessesRunning()}`)
  stopSemantic()
  stopDesktopControl('Openus is closing.')
  const restoringApps = desktopRestoring()
  const restoredApps = closeDesktopAccess()
  quitting = true
  if (restoringApps || agentBrowserRunning() || nativeBrowserRunning() || runtimeProcessesRunning()) {
    event.preventDefault()
    abortAllChat()
    void Promise.allSettled([restoredApps, closeAgentBrowser({ force: true })]).finally(stopRuntimeProcesses).finally(() => app.quit())
  }
})

app.on('will-quit', () => {
  markQuit('will-quit')
  void closeAgentBrowser({ force: true })
  markQuit('agent browser')
  closeClaudeSessions()
  markQuit('claude sessions')
  try { closeCodexSessions() } catch (error) { console.error('[will-quit] closeCodexSessions failed', error); flog('engine-codex', error) }
  markQuit('codex sessions')
  closeOfficeHost()
  markQuit('office host')
  globalShortcut.unregisterAll()
  stopSessionWatch()
  stopKeeper()
  stopStanding()
  stopActivityWatch()
  markQuit('watchers')
  for (const watcher of watchers) void watcher.close()
  killAllEngineChildrenSync()
  markQuit('done')
  if (isHidden) app.exit(0)
})
app.on('quit', () => markQuit('quit'))

app.on('window-all-closed', () => {
  if (isHidden || vaultFailed) app.quit()
})
