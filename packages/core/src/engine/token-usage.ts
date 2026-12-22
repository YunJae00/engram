export const isTokenCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export const chargedTokens = (whole: unknown, cached: unknown): number | undefined =>
  isTokenCount(whole) ? whole - (isTokenCount(cached) && cached <= whole ? cached : 0) : undefined
