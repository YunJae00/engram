export const READS_AT_ONCE = 3

export function readGate(): <T>(reads: boolean, work: () => Promise<T>) => Promise<T> {
  let reading = 0, acting = false
  const waiting: { reads: boolean; go: () => void }[] = []
  const pump = (): void => {
    for (let next = waiting[0]; next && !acting && (next.reads ? reading < READS_AT_ONCE : reading === 0); next = waiting[0]) {
      waiting.shift()
      if (next.reads) reading++
      else acting = true
      next.go()
    }
  }
  return async (reads, work) => {
    await new Promise<void>(go => { waiting.push({ reads, go }); pump() })
    try { return await work() } finally {
      if (reads) reading--
      else acting = false
      pump()
    }
  }
}
