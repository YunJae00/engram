const STAR = { cx: 13.9, cy: 10.1, R: 5.25, r: 3.2, sw: 2.25, tilt: 12 }
const STAR_PATH = `M${Array.from({ length: 10 }, (_, k) => {
  const a = -Math.PI / 2 + (k * Math.PI) / 5
  const rad = k % 2 === 0 ? STAR.R : STAR.r
  return `${(STAR.cx + rad * Math.cos(a)).toFixed(2)} ${(STAR.cy + rad * Math.sin(a)).toFixed(2)}`
}).join('L')}Z`
const TRAIL = [
  [8.6, 15.4, 1.6],
  [5.8, 18.0, 1.15],
  [3.75, 20.05, 0.75],
] as const
const TRAIL_DETAIL_MIN = 20

export function Bot({ size = 15 }: { size?: number }) {
  const dots = size >= TRAIL_DETAIL_MIN ? 3 : 2
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d={STAR_PATH} transform={`rotate(${STAR.tilt} ${STAR.cx} ${STAR.cy})`} stroke="currentColor" strokeWidth={STAR.sw} strokeLinejoin="round" />
      {TRAIL.slice(0, dots).map(([cx, cy, r]) => <circle key={cx} cx={cx} cy={cy} r={r} />)}
    </svg>
  )
}
