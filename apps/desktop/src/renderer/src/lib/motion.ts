type Duration = '--motion-fast' | '--motion' | '--motion-slow' | '--motion-enter'
type Easing = '--ease' | '--ease-in-out' | '--ease-exit'

const token = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

export const motionCurve = (name: Easing): string => token(name)

export function motionMs(name: Duration): number {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return 0
  const value = token(name)
  return parseFloat(value) * (value.endsWith('ms') ? 1 : 1000)
}

export function motionEase(name: Easing): (progress: number) => number {
  const [x1, y1, x2, y2] = (token(name).match(/-?[\d.]+/g) ?? []).map(Number) as [number, number, number, number]
  const curve = (a: number, b: number, t: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3
  return (progress) => {
    if (progress <= 0 || progress >= 1) return Math.max(0, Math.min(1, progress))
    let low = 0, high = 1
    for (let step = 0; step < 24; step++) {
      const mid = (low + high) / 2
      if (curve(x1, x2, mid) < progress) low = mid
      else high = mid
    }
    return curve(y1, y2, (low + high) / 2)
  }
}
