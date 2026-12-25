import type { WebCourier } from 'core'

const reads = new Map<string, { tried: number; failed: number; last: string }>()

export function countedCourier(lane: string, courier: WebCourier): WebCourier {
  const count = { tried: 0, failed: 0, last: '' }
  reads.set(lane, count)
  return {
    ...courier,
    async fetchPage(url, signal) {
      count.tried++
      try { return await courier.fetchPage(url, signal) } catch (error) {
        if (signal?.aborted) count.tried--
        else { count.failed++; count.last = error instanceof Error ? error.message : String(error) }
        throw error
      }
    },
  }
}

export function pageDown(lane: string): string | undefined {
  const count = reads.get(lane)
  reads.delete(lane)
  return count && count.tried > 0 && count.failed === count.tried ? count.last || 'no page could be read' : undefined
}
