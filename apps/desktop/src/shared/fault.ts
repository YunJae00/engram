export const faultText = (key: string, detail = ''): string => `fault:${key} ${detail}`.trim()
export const faultKey = (message: string): string | undefined => /\bfault:([A-Za-z.]+)/.exec(message)?.[1]
export class Fault extends Error {
  constructor(readonly key: string, detail = '') { super(faultText(key, detail)) }
}
