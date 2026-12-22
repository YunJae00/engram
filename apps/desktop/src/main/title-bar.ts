export const TITLE_HEIGHT = 48
export const GROUND = { dark: '#1B1B1D', light: '#FFFFFF' } as const
const SIDEBAR = { dark: '#222224', light: '#F7F7F8' } as const
const SYMBOL = { dark: '#C9C9CD', light: '#4A4B50' } as const
export const SCRIM = { dark: { rgb: [0, 0, 0], alpha: 0.5 }, light: { rgb: [32, 33, 36], alpha: 0.28 } } as const

const under = (hex: string, scrim: (typeof SCRIM)[keyof typeof SCRIM]): string => `#${[1, 3, 5].map((at, i) => Math.round(parseInt(hex.slice(at, at + 2), 16) * (1 - scrim.alpha) + scrim.rgb[i]! * scrim.alpha).toString(16).padStart(2, '0')).join('').toUpperCase()}`

export function titleBarColors(dark: boolean, dimmed: boolean, onList: boolean): { color: string; symbolColor: string } {
  const theme = dark ? 'dark' : 'light'
  const ground = (onList ? SIDEBAR : GROUND)[theme]
  return dimmed ? { color: under(ground, SCRIM[theme]), symbolColor: under(SYMBOL[theme], SCRIM[theme]) } : { color: ground, symbolColor: SYMBOL[theme] }
}
