import type { AgentTool } from './agent-loop.js'
import type { Bot } from './bots.js'
import { CALLED_IN_MAX } from './delegated-tasks.js'
import { LOOKUP_TOOLS } from './team-hire-tools.js'
import { isUntitledBotName } from './untitled-bot.js'

const WORD = /[\p{L}\p{N}]/u
const CALLED_IN_TOOLS = new Set([...LOOKUP_TOOLS, 'file_read', 'file_read_package', 'file_read_workbook', 'find_files'].filter(name => name !== 'ask_person'))
const fold = (text: string): string => text.normalize('NFC').toLowerCase()

export function mentionRoster(bots: readonly Bot[], room: string): Bot[] {
  return bots.filter(bot => bot.id !== room && !bot.hidden && bot.name.trim() && !isUntitledBotName(bot.name.trim()))
}

export function mentions(text: string, roster: readonly Pick<Bot, 'id' | 'name'>[]): string[] {
  const said = fold(text)
  const names = roster.map(bot => ({ id: bot.id, key: fold(bot.name.trim()) })).filter(one => one.key).sort((a, b) => b.key.length - a.key.length)
  const found: string[] = []
  for (let at = said.indexOf('@'); at >= 0; at = said.indexOf('@', at + 1)) {
    const before = [...said.slice(Math.max(0, at - 2), at)].at(-1)
    if (before && WORD.test(before)) continue
    const hit = names.find(one => said.startsWith(one.key, at + 1))
    if (hit && !found.includes(hit.id)) found.push(hit.id)
  }
  return found
}

export const calledIn = (text: string, bots: readonly Bot[], room: string): Bot[] => mentions(text, mentionRoster(bots, room)).slice(0, CALLED_IN_MAX).map(id => bots.find(bot => bot.id === id)!)

export const calledInTools = (menu: readonly AgentTool[]): AgentTool[] => menu.filter(tool => CALLED_IN_TOOLS.has(tool.name))
