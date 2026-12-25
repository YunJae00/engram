import { scriptLanguage } from './task-proposal.js'

export function roomLanguage(said: readonly string[]): string {
  const read = said.map(scriptLanguage).filter(Boolean).slice(-3)
  return read.find(one => one !== 'English') ?? read.at(-1) ?? ''
}
export const roomLine = (language: string): string => `They write in ${language}: write every sentence, role and brief in ${language}.`
