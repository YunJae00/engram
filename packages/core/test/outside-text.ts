const BLOCK = /\[outside text from (.+), key ([0-9a-f]{8})\]\n([\s\S]*?)\n\[end of outside text from \1, key \2\]/

export const unwrapped = (text: string): string => text.replace(BLOCK, '$3')
export const inside = (text: string, from: string): string | undefined => {
  const found = BLOCK.exec(text.slice(text.indexOf(`[outside text from ${from}, key `)))
  return found?.[1] === from ? found[3] : undefined
}
export const insidePart = (text: string, actor: string, part: string): string | undefined => {
  const at = text.indexOf(`- ${actor} (${part}) `)
  if (at < 0) return undefined
  const tail = text.slice(at), next = tail.indexOf('\n- '), block = tail.indexOf(`[outside text from ${actor}, key `)
  return block < 0 || next >= 0 && next < block ? undefined : inside(tail, actor)
}
export const FENCE = /\[(end of )?outside text from /
