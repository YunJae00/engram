import { BUILTIN_TEMPLATES, importTemplate, type Bot, type VaultPaths } from 'core'
import type { BotDto } from '../shared/types.js'

type Created = (bot: Bot) => Promise<void> | void

export async function createFromTemplate(paths: VaultPaths, templateId: unknown, options: unknown, created: Created): Promise<BotDto> {
  const template = BUILTIN_TEMPLATES.find(t => t.id === templateId)
  if (!template?.avatar) throw new Error('no such template')
  const given = typeof options === 'object' && options !== null ? (options as { name?: unknown }).name : undefined
  const name = given !== undefined ? given : template.name
  const bot = await importTemplate(paths, { ...template, avatar: { ...template.avatar }, name })
  await created(bot)
  return bot
}
