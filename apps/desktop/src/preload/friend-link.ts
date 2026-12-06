import { contextBridge, ipcRenderer } from 'electron'
import type { FriendLinkBridge } from '../shared/friend-link.js'

const bridge: FriendLinkBridge = {
  listen: on => { ipcRenderer.on('friend-link:call', (_event, call) => on(call)) },
  post: message => ipcRenderer.send('friend-link:post', message),
}

contextBridge.exposeInMainWorld('friendLink', bridge)
