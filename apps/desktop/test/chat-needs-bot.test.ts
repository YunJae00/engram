import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = resolve(import.meta.dirname, '../src/renderer/src')
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(one => one.isDirectory() ? files(join(dir, one.name)) : /\.tsx?$/.test(one.name) ? [join(dir, one.name)] : [])

const chatRequests = (): { file: string; botId: boolean }[] => files(SRC).flatMap(file => [...readFileSync(file, 'utf8').matchAll(/\bchatSend\(\{([^}]*)\}/g)].map(([, fields]) => ({ file: relative(SRC, file), botId: /\bbotId\b/.test(fields!) })))

describe('every chat request the renderer sends', () => {
  it('names the bot it is for', () => {
    expect(chatRequests().length).toBeGreaterThan(0)
    expect(chatRequests().filter(one => !one.botId).map(one => one.file)).toEqual(['components/CosmosChat.tsx'])
  })
})
