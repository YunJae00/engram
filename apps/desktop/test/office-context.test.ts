import { expect, it, vi } from 'vitest'
const host = vi.hoisted(() => ({ apps: { outlook: true, excel: true, word: true, powerpoint: true } as unknown, request: vi.fn(async (_op: string, args: unknown) => ({ drafted: true, args })) }))
vi.mock('electron', () => ({ screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }) } }))
vi.mock('../src/main/office-host.js', () => ({ officeApps: () => host.apps, officeSupported: () => true, officeRequest: host.request }))
vi.mock('../src/main/desktop-access.js', () => ({ bindDesktopForLane: vi.fn() }))
vi.mock('../src/main/work-preview.js', () => ({ showWorkPreview: vi.fn(), officeWorkPreview: vi.fn(() => () => undefined) }))
vi.mock('../src/main/desktop-control.js', () => ({ assertDesktopTurnNotStopped: vi.fn() }))
vi.mock('../src/main/application-work.js', () => ({ applicationWork: vi.fn(), clearApplicationWork: vi.fn() }))
import { officeAgentTools } from '../src/main/office-live.js'
import { appOffice } from '../src/main/office-port.js'
it('a mail draft needs no recipient: the draft tool takes a body alone and goes to the draft command only', async () => {
  const draft = officeAgentTools('bot-one', [], appOffice).find(tool => tool.name === 'outlook_draft')!
  expect(draft.argsSchema).toMatchObject({ required: ['body'] })
  await draft.run({ body: 'The club meets on Friday at 7 in room 3.' }, { task: 'Draft the club notice mail' })
  expect(host.request).toHaveBeenCalledTimes(1)
  expect(host.request.mock.calls[0]![0]).toBe('outlook.draft')
  expect(host.request.mock.calls[0]![1]).not.toHaveProperty('to')
})
it('no office tool is offered when no office apps are available', () => {
  host.apps = null
  expect(officeAgentTools('bot-one', [], appOffice)).toEqual([])
})
