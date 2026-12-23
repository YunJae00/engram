import { listTasks, type DelegatedTask, type VaultPaths } from 'core'
import type { DeskHudDto } from '../shared/desktop.js'
import { placeOf, workChannel } from '../shared/place.js'
import { readsKorean } from '../shared/reads-korean.js'
import { cardFate } from '../shared/task-waits.js'
import { clearDeskEnd, deskEnds, onDeskEnds, type DeskEnd } from './desk-ends.js'
import { tapBroadcast } from './engine-health.js'
import { showDeskHud } from './desktop-overlay.js'
import { flog } from './flog.js'

const APP_CARD = 'engram://app/'

export function deskHud(tasks: readonly DelegatedTask[], ended: ReadonlyMap<string, DeskEnd>): DeskHudDto | null {
  const open = tasks.flatMap(task => task.approvals.filter(card => card.url.startsWith(APP_CARD) && !card.settled && !cardFate(task, card)).map(card => ({ task, card })))
    .sort((a, b) => b.card.at.localeCompare(a.card.at))[0]
  if (open) return { lane: workChannel(open.task), kind: 'confirm', text: open.card.words, card: { task: open.task.id, id: open.card.id, lang: readsKorean(open.task.goal) ? 'ko' : 'en' } }
  const last = [...ended].at(-1)
  return last ? { lane: last[0], ...last[1] } : null
}

let vault: VaultPaths | undefined
let shownKey = 'null'
let pending: Promise<void> | undefined
let again = false

async function show(): Promise<void> {
  do {
    again = false
    const next = vault ? deskHud(await listTasks(vault), deskEnds()) : null
    const key = JSON.stringify(next)
    if (key !== shownKey) { shownKey = key; showDeskHud(next) }
  } while (again)
}

function refresh(): void {
  if (pending) { again = true; return }
  pending = show().catch(error => flog('desk-hud', error)).finally(() => { pending = undefined })
}

export function watchDeskHud(paths: VaultPaths): void {
  vault = paths
  onDeskEnds(refresh)
  tapBroadcast(event => {
    if (event.type === 'tasks:changed') refresh()
    else if (event.type === 'bot:working') for (const lane of [...deskEnds().keys()]) if (placeOf(lane)?.channel === event.channel) clearDeskEnd(lane)
  })
}
