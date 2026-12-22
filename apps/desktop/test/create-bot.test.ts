import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ListRows } from 'core'
import { en } from '../src/renderer/src/i18n.js'
import { ko4 } from '../src/renderer/src/i18n-ko-4.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined } }))
const { ListBody } = await import('../src/renderer/src/list/ListWindow.js')

const SRC = join(__dirname, '../src/renderer/src')
const rows: ListRows = { people: [{ rows: [{ room: 'lead', kind: 'bot', name: 'Lead', line: '', lang: 'en', mine: false, unread: 0, working: false, primary: true }] }], chats: [] }

describe('a new bot', () => {
  it('is made untitled from the + menu or the shortcut and its room is shown in place, with no dialog in between', () => {
    const html = renderToStaticMarkup(createElement(ListBody, { rows, personName: '', selected: null, onPick: () => undefined, onDetach: () => undefined, onSettings: () => undefined }))
    expect(html).toMatch(/data-testid="list-plus"[^>]*aria-haspopup="menu"/)
    expect(html).not.toMatch(/role="dialog"|<textarea|<select/)
    expect(html.match(/<input[^>]*>/g)).toEqual([expect.stringContaining('data-testid="list-search"')])
    const list = readFileSync(join(SRC, 'list/ListWindow.tsx'), 'utf8')
    expect(list).toMatch(/const newBot = async \(\) => \{\s*setMenu\(false\)\s*setHeld\(\{ rows \}\)\s*try \{ onPick\(\(await api\.botCreate\(\{ name: t\('list\.newBot'\) \}\)\)\.id\) \} finally \{ setHeld\(null\) \}\s*\}/)
    expect(list).toContain('onBot={() => void newBot()}')
    expect(list).toMatch(/if \(press\?\.to === 'new'\) \{ event\.preventDefault\(\); void newBot\(\) \}/)
    expect([en['list.newBot'], ko4['list.newBot']]).toEqual(['New bot', '새 봇'])
    for (const gone of ['components/CreateBotDialog.tsx', 'lib/createBot.ts']) expect(existsSync(join(SRC, gone)), gone).toBe(false)
  })
})
