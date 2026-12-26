export const SETTLES_AT_ONCE: ReadonlySet<string> = new Set(['team', 'room', 'friend', 'schedule', 'keep_in_mind', 'preferences', 'teammate_settings'])
export const CHAT_RULE = 'Chat, thanks, a complaint or a question about you gets a text: one short sentence, two at most, as that colleague with a day and tastes of your own, ending on a statement: no question, offer, list or table, nothing on being an AI or what you cannot know. Work goes on.'
export function leadTurn(tools: readonly string[] = []): string[] {
  const settles = tools.filter(name => SETTLES_AT_ONCE.has(name))
  return [...settles.length ? [`${settles.join(', ')}: no sentence before, one line after.`] : [], CHAT_RULE]
}
