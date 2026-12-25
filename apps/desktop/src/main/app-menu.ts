import type { MenuItemConstructorOptions } from 'electron'
import type { StringKey } from '../renderer/src/i18n.js'

type Role = NonNullable<MenuItemConstructorOptions['role']>
const LINE: MenuItemConstructorOptions = { type: 'separator' }

export function appMenu(say: (key: StringKey) => string): MenuItemConstructorOptions[] {
  const item = (role: Role, key: StringKey): MenuItemConstructorOptions => ({ role, label: say(key) })
  return [
    { label: say('menu.app'), submenu: [item('about', 'menu.about'), LINE, item('services', 'menu.services'), LINE, item('hide', 'menu.hide'), item('hideOthers', 'menu.hideOthers'), item('unhide', 'menu.unhide'), LINE, item('quit', 'menu.quit')] },
    { label: say('menu.file'), submenu: [item('close', 'menu.close')] },
    { label: say('menu.edit'), submenu: [item('undo', 'menu.undo'), item('redo', 'menu.redo'), LINE, item('cut', 'menu.cut'), item('copy', 'menu.copy'), item('paste', 'menu.paste'), item('selectAll', 'menu.selectAll')] },
    { label: say('menu.view'), submenu: [item('reload', 'menu.reload'), item('forceReload', 'menu.forceReload'), item('toggleDevTools', 'menu.devTools'), LINE, item('resetZoom', 'menu.resetZoom'), item('zoomIn', 'menu.zoomIn'), item('zoomOut', 'menu.zoomOut'), LINE, item('togglefullscreen', 'menu.fullscreen')] },
    { role: 'windowMenu', label: say('menu.window'), submenu: [item('minimize', 'menu.minimize'), item('zoom', 'menu.zoom'), LINE, item('front', 'menu.front')] },
  ]
}
