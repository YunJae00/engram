export const UNTITLED_BOT_NAME = 'New bot'
export const UNTITLED_BOT_NAMES: readonly string[] = [UNTITLED_BOT_NAME, '새 봇', 'New bot', '새 코멧']

export function isUntitledBotName(name: string | undefined): boolean {
  return name !== undefined && UNTITLED_BOT_NAMES.includes(name)
}
