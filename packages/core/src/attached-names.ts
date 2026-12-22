export const attachedNames = (ids: readonly string[]): string => ids.map(id => id.slice(37)).filter(Boolean).join(', ')

export const messageWords = (text: string, ids: readonly string[] = []): string => text.trim() ? text : attachedNames(ids)

export const withAttached = (text: string, ids: readonly string[] = []): string => {
  const names = attachedNames(ids)
  return names ? [text, `Attached: ${names}`].filter(Boolean).join('\n\n') : text
}
