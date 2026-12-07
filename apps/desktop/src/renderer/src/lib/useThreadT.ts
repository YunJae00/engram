import { useSyncExternalStore } from 'react'
import { botThreads } from './botThreadsLive.js'
import { threadLang, threadT, type ThreadTranslate } from './threadLang.js'

const NONE: { role: string; text: string }[] = []

export function useThreadT(botId?: string | null): ThreadTranslate {
  const shown = () => (botId ? botThreads.thread(botId).messages : NONE)
  const messages = useSyncExternalStore(botThreads.subscribe, shown, shown)
  return threadT(threadLang(messages))
}
