import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const main = (file: string): string => fileURLToPath(new URL(`../src/main/${file}`, import.meta.url))

it('has no second model that speaks before the lead: the quick voice, its line queue and the host first line are gone', () => {
  for (const file of ['voice-line.ts', 'engine-claude-voice.ts', 'first-line.ts']) expect(existsSync(main(file)), file).toBe(false)
  for (const file of ['engine-claude.ts', 'engine-codex.ts', 'answer.ts', 'ipc.ts', 'index.ts']) expect(readFileSync(main(file), 'utf8'), file).not.toMatch(/askInTurn|warmQuick|\bquick\(|SAFETY_LINE|beginFirstLine/)
})

it('starts the lead itself on every message, so the first visible words are the lead\'s own', () => {
  const answer = readFileSync(main('answer.ts'), 'utf8')
  expect(answer).not.toMatch(/await quick|ack\(/)
  expect(answer).toContain("step('lead', notes,")
})
