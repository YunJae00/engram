const DIGITS_WITH_FINAL = '013678'
const DIGITS_WITH_RIEUL = '178'
const TOWARD = '\uC73C\uB85C'

type Final = 'none' | 'rieul' | 'other'

function finalOf(value: string | number): Final {
  const said = String(value).normalize('NFC').replace(/[^\p{L}\p{N}]+$/u, ''), last = said.at(-1) ?? ''
  const code = last.charCodeAt(0)
  if (code >= 0xac00 && code <= 0xd7a3) {
    const jong = (code - 0xac00) % 28
    return jong === 0 ? 'none' : jong === 8 ? 'rieul' : 'other'
  }
  if (/[0-9]/.test(last)) return DIGITS_WITH_RIEUL.includes(last) ? 'rieul' : DIGITS_WITH_FINAL.includes(last) ? 'other' : 'none'
  return latinFinal(said.match(/[A-Za-z]+$/)?.[0] ?? '')
}

function latinFinal(word: string): Final {
  if (word.length <= 4 && word === word.toUpperCase()) return /[LR]$/.test(word) ? 'rieul' : /[MN]$/.test(word) ? 'other' : 'none'
  const lower = word.toLowerCase()
  if (lower.endsWith('l')) return 'rieul'
  return /(?:[mn]|ng|ck|[aeiou][bckpt])$/.test(lower) ? 'other' : 'none'
}

export function particle(value: string | number, closed: string, open: string): string {
  const final = finalOf(value)
  return final === 'none' || (final === 'rieul' && closed === TOWARD) ? open : closed
}

export function withParticles(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)(?::([^/}]+)\/([^}]+))?\}/g, (match, name: string, closed?: string, open?: string) => {
    if (!(name in vars)) return match
    const value = vars[name]!
    return closed && open ? particle(value, closed, open) : String(value)
  })
}
