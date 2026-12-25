import { expect, it, vi } from 'vitest'
const fake = vi.hoisted(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  return {
    steps: [] as string[],
    models: [] as (string | undefined)[],
    microphone: true,
    permission: async (): Promise<'on' | 'off'> => 'off',
    asked: [] as { lane: string; permission?: string }[],
  }
})
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => 'no-app-data' }, ipcMain: { handle: () => undefined }, systemPreferences: {} }))
vi.mock('../src/main/desktop-permission.js', () => ({ permissionFailure: async (reason: string) => ({ reason, permission: 'microphone' }) }))
vi.mock('../src/main/desktop-permission-state.js', async original => ({
  ...await original<typeof import('../src/main/desktop-permission-state.js')>(),
  waitForPermission: async (lane: string, failure: { permission?: string }) => {
    fake.asked.push({ lane, permission: failure.permission })
    const answer = await fake.permission()
    if (answer === 'on') fake.microphone = true
    return answer
  },
}))
vi.mock('../src/main/speech-model.js', () => ({ speechModelDir: () => 'profile/speech-model', speechModel: async () => { fake.steps.push('download') } }))
vi.mock('../src/main/desktop-host.js', () => ({
  DesktopHost: class {
    closed = false
    constructor(_revoked: unknown, _heard: unknown, model?: string) { fake.models.push(model) }
    close() { this.closed = true }
    async request(method: string, args: Record<string, unknown>) {
      fake.steps.push(args['do'] ? `${method}:${String(args['do'])}` : method)
      return method === 'permissionState' ? { microphone: fake.microphone } : { listening: args['do'] === 'start' }
    }
  },
}))
import { speechInput } from '../src/main/speech.js'
import { desktopFailure } from '../src/main/desktop-failure.js'
import { isAllowedExternalUrl } from '../src/main/security.js'
import { answerHtml } from '../src/renderer/src/markdown.js'

it('on Windows a press checks the microphone setting, gets the model ready, and only then listens, all in the helper that has the model', async () => {
  fake.steps.length = 0
  const listen = speechInput(async () => undefined)
  await listen('a', true)
  await listen(null, true)
  expect(fake.steps).toEqual(['permissionState', 'download', 'listen:start', 'listen:stop'])
  expect(fake.models).toEqual(['profile/speech-model'])
})

it('a microphone turned off in Windows settings asks the person in the room and starts nothing until it is turned on', async () => {
  fake.steps.length = 0
  fake.asked.length = 0
  fake.microphone = false
  fake.permission = async () => 'off'
  const listen = speechInput(async () => undefined)
  await expect(listen('a', true)).rejects.toThrow('Microphone')
  expect(fake.steps).toEqual(['permissionState'])
  fake.permission = async () => 'on'
  await listen('b', true)
  expect(fake.asked).toEqual([{ lane: 'bot-a', permission: 'microphone' }, { lane: 'bot-b', permission: 'microphone' }])
  expect(fake.steps).toEqual(['permissionState', 'listen:stop', 'permissionState', 'download', 'listen:start'])
})

it('the helper refusing for the Windows microphone setting reads as that setting being off, with the Windows settings page to open', () => {
  const failure = desktopFailure(new Error('Allow Openus in Windows Settings → Privacy & security → Microphone'))
  expect(failure).toMatchObject({ error: 'microphone_denied', retry: 'blocked', delivery: 'not_delivered', settingsUrl: 'ms-settings:privacy-microphone' })
  expect(isAllowedExternalUrl('ms-settings:privacy-microphone')).toBe(true)
  expect(isAllowedExternalUrl('ms-settings:privacy-webcam')).toBe(false)
  expect(answerHtml(`[마이크 설정](<${failure.settingsUrl}>)`)).toContain('target="_blank"')
})
