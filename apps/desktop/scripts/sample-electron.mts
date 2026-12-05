export * from './runner-electron.mts'
const inert: unknown = new Proxy(function () {}, { get: (_t, key) => key === 'then' ? undefined : inert, apply: () => inert, construct: () => inert as object })
export const BrowserWindow = inert, Menu = inert, Notification = inert, Tray = inert, clipboard = inert, crashReporter = inert, desktopCapturer = inert, dialog = inert
export const globalShortcut = inert, ipcMain = inert, nativeImage = inert, nativeTheme = inert, powerMonitor = inert, screen = inert, session = inert, shell = inert, systemPreferences = inert
