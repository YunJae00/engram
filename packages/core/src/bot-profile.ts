import type { FileCard } from './agent-loop.js'
import { shownFacts } from './bot-memory.js'
import { loadBots, readBotTranscript, type Bot } from './bots.js'
import { readRooms } from './group-rooms.js'
import { readRuns, type RunLine, type RunState } from './schedule-runs.js'
import { keptItem } from './schedule-tools.js'
import type { Schedule } from './schedule.js'
import type { VaultPaths } from './vault.js'

export interface ProfileRoutine { what: string; schedule?: Schedule; paused?: true; last?: { at: string; state: Exclude<RunState, 'unread'> } }
export interface BotProfile { facts: string[]; routines: ProfileRoutine[]; files: FileCard[] }

const FACTS_SHOWN = 20
const FILES_SHOWN = 20

function madeFiles(turns: readonly { files?: FileCard[] }[]): FileCard[] {
  const out: FileCard[] = [], gone = new Set<string>()
  for (const turn of [...turns].reverse()) for (const card of [...turn.files ?? []].reverse()) {
    if (!gone.has(card.href)) out.push({ name: card.name, href: card.href })
    gone.add(card.href)
    for (const old of card.replaces ?? []) gone.add(old)
  }
  return out
}

async function turnsBy(paths: VaultPaths, bot: Bot): Promise<{ at: string; files?: FileCard[] }[]> {
  const rooms = [bot.id, ...(await readRooms(paths)).filter(room => room.members.includes(bot.id)).map(room => room.id)]
  const turns = (await Promise.all(rooms.map(room => readBotTranscript(paths, room).catch(() => [])))).flat()
  return turns.filter(turn => turn.role === 'assistant' && turn.files?.length && (turn.by?.id ?? bot.id) === bot.id).sort((a, b) => a.at.localeCompare(b.at))
}

export async function botProfile(paths: VaultPaths, botId: string): Promise<BotProfile | null> {
  const bot = (await loadBots(paths)).find(one => one.id === botId)
  if (!bot) return null
  const runs = (await readRuns(paths)).filter((line): line is RunLine & { state: Exclude<RunState, 'unread'> } => line.state !== 'unread')
  const routines = (bot.tasks ?? []).filter(keptItem).map((task): ProfileRoutine => {
    const last = runs.filter(line => line.task === task.id).at(-1)
    return { what: task.goal, ...(task.schedule ? { schedule: task.schedule } : {}), ...(task.paused ? { paused: true } : {}), ...(last ? { last: { at: last.at, state: last.state } } : {}) }
  })
  return { facts: await shownFacts(paths, bot.id, FACTS_SHOWN), routines, files: madeFiles(await turnsBy(paths, bot)).slice(0, FILES_SHOWN) }
}
