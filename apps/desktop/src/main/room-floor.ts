interface Waiting { botId: string; finished: number; granted: (() => void)[] }
interface Floor { holder?: string; waiting: Waiting[] }

export function roomFloor() {
  const rooms = new Map<string, Floor>()
  let finishing = 0
  const grant = (room: string, floor: Floor): void => {
    const next = floor.waiting.filter(one => one.finished).sort((a, b) => a.finished - b.finished)[0] ?? floor.waiting[0]
    if (!next) { rooms.delete(room); return }
    floor.waiting.splice(floor.waiting.indexOf(next), 1)
    floor.holder = next.botId
    for (const go of next.granted) go()
  }
  return {
    speaking: (room: string): string | undefined => rooms.get(room)?.holder,
    holds: (room: string, botId: string): boolean => rooms.get(room)?.holder === botId,
    take(room: string, botId: string, finished: boolean): Promise<void> {
      const floor = rooms.get(room) ?? { waiting: [] }
      rooms.set(room, floor)
      if (!floor.holder) floor.holder = botId
      if (floor.holder === botId) return Promise.resolve()
      return new Promise(resolve => {
        const kept = floor.waiting.find(one => one.botId === botId)
        const at = finished ? ++finishing : 0
        if (kept) { kept.finished ||= at; kept.granted.push(resolve) }
        else floor.waiting.push({ botId, finished: at, granted: [resolve] })
      })
    },
    leave(room: string, botId: string): void {
      const floor = rooms.get(room)
      if (!floor) return
      const kept = floor.waiting.find(one => one.botId === botId)
      if (kept) { floor.waiting.splice(floor.waiting.indexOf(kept), 1); for (const go of kept.granted) go() }
      if (floor.holder === botId) { floor.holder = undefined; grant(room, floor) }
      else if (!floor.holder && !floor.waiting.length) rooms.delete(room)
    },
  }
}
