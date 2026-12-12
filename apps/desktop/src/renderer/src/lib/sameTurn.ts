export type TurnKeys = { message: unknown; kind: string; activity: string | null; live: boolean; arrived?: boolean; divider: string | null; lang: string; anchor: string; skipFiles: string; speaker?: { id: string; name: string; avatar?: unknown }; time?: string | null; names?: readonly string[] | undefined; past?: boolean; carded?: boolean; picked?: string; onResend?: (() => void) | undefined }

export function sameTurn(a: TurnKeys, b: TurnKeys): boolean {
  if (a.message !== b.message || a.kind !== b.kind || a.activity !== b.activity || a.live !== b.live || a.arrived !== b.arrived || a.divider !== b.divider || a.lang !== b.lang || a.anchor !== b.anchor || a.skipFiles !== b.skipFiles || a.time !== b.time || a.names !== b.names || a.past !== b.past || a.carded !== b.carded || a.picked !== b.picked || a.onResend !== b.onResend || a.speaker?.id !== b.speaker?.id || a.speaker?.name !== b.speaker?.name || a.speaker?.avatar !== b.speaker?.avatar) return false
  return true
}
