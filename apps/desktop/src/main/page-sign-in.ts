import { hostOf, type SignIn } from 'core'
import { agentAbortable } from './agent-browser.js'
import { handedBack, takeOver } from './agent-view.js'
import type { Ask } from './page-actions.js'
import { signInCard } from '../shared/place.js'

export const signInFor = (channel: string, askFor: (channel: string, confirm: Ask) => Ask | undefined): SignIn => async (url, signal) => {
  const ask = askFor(channel, async () => { takeOver(channel); return 'approve' })
  if (!ask || await ask({ words: hostOf(url) ?? url, url: signInCard(channel) }) !== 'approve') return false
  await agentAbortable(handedBack(channel) ?? Promise.resolve(), signal)
  return true
}
