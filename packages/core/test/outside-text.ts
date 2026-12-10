const BLOCK = /\[outside text from (.+), key ([0-9a-f]{8})\]\n([\s\S]*?)\n\[end of outside text from \1, key \2\]/

export const unwrapped = (text: string): string => text.replace(BLOCK, '$3')
export const inside = (text: string, from: string): string | undefined => {
  const found = BLOCK.exec(text.slice(text.indexOf(`[outside text from ${from}, key `)))
  return found?.[1] === from ? found[3] : undefined
}
export const FENCE = /\[(end of )?outside text from /
