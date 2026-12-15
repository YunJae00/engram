export type TurnKeys = { message: unknown; kind: string; activity: string | null; live: boolean; arrived?: boolean; divider: string | null; lang: string; anchor: string; skipFiles: string; speaker?: { id: string; name: string; avatar?: unknown }; time?: string | null; names?: readonly string[] | undefined; past?: boolean; onResend?: (() => void) | undefined; sender?: { room: string; key: string } | undefined; wait?: string | undefined }

export function sameTurn(a: TurnKeys, b: TurnKeys): boolean {
  if (a.message !== b.message || a.kind !== b.kind || a.activity !== b.activity || a.live !== b.live || a.arrived !== b.arrived || a.divider !== b.divider || a.lang !== b.lang || a.anchor !== b.anchor || a.skipFiles !== b.skipFiles || a.time !== b.time || a.names !== b.names || a.past !== b.past || a.onResend !== b.onResend || a.sender?.room !== b.sender?.room || a.sender?.key !== b.sender?.key || a.wait !== b.wait || a.speaker?.id !== b.speaker?.id || a.speaker?.name !== b.speaker?.name || a.speaker?.avatar !== b.speaker?.avatar) return false
  return true
}
