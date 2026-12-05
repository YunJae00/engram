import type { BotThread } from './botThreads.js'

export type BotActivity = 'ready' | 'running' | 'waiting' | 'error'

export function botActivity(thread: BotThread | undefined, active = false, waiting = false): BotActivity {
  const running = thread?.busy || (active && !thread?.stopped)
  if (running && waiting) return 'waiting'
  if (running) return 'running'
  return thread?.messages.at(-1)?.error ? 'error' : 'ready'
}

export function activitySnapshot(threads: Readonly<Record<string, BotThread>>): string {
  return JSON.stringify(Object.entries(threads).map(([id, thread]) => [id, botActivity(thread)]))
}
