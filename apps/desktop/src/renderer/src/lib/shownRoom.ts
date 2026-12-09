export function shownAfter(selected: string | null, back: string | null, was: ReadonlySet<string>, now: ReadonlySet<string>): string | null {
  if (selected && now.has(selected)) return back && !now.has(back) ? back : null
  return selected ?? [...was].find(room => !now.has(room)) ?? null
}
