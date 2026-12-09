export type TurnKeys = { message: unknown; kind: string; typing: string | null; live: boolean; divider: string | null; lang: string; anchor: string; work: readonly string[]; skipFiles: string; speaker?: { id: string; name: string; avatar?: unknown }; time?: string | null; names?: readonly string[] | undefined; past?: boolean; onResend?: (() => void) | undefined }

export function sameTurn(a: TurnKeys, b: TurnKeys): boolean {
  if (a.message !== b.message || a.kind !== b.kind || a.typing !== b.typing || a.live !== b.live || a.divider !== b.divider || a.lang !== b.lang || a.anchor !== b.anchor || a.skipFiles !== b.skipFiles || a.time !== b.time || a.names !== b.names || a.past !== b.past || a.onResend !== b.onResend || a.speaker?.id !== b.speaker?.id || a.speaker?.name !== b.speaker?.name || a.speaker?.avatar !== b.speaker?.avatar) return false
  if (a.work.length !== b.work.length) return false
  for (let i = 0; i < a.work.length; i++) if (a.work[i] !== b.work[i]) return false
  return true
}
