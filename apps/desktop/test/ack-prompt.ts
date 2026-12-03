import { contextText, promptFor, QUICK_BASE } from '../../../packages/core/src/prompt.js'
import { firstLineState } from '../src/main/first-line.js'

export const quickPrompt = (message: string, said?: readonly string[]): string => `${QUICK_BASE}\n${promptFor('quick', { message, ...(said ? { said } : {}) })}`
export const firstLineNote = (channel: string): string => contextText({ firstLine: firstLineState(channel) })
