import { afterEach, expect, it, vi } from 'vitest'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))
import { execFileSync } from 'node:child_process'
import { runWindowsPowerShell } from '../scripts/windows-powershell.mjs'

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks() })

it('runs Windows PowerShell with its own module path, not the one a newer PowerShell handed down', () => {
  vi.stubEnv('PSModulePath', 'C:\\Program Files\\PowerShell\\7\\Modules')
  vi.stubEnv('psmodulepath', 'C:\\Users\\me\\Documents\\PowerShell\\Modules')
  vi.stubEnv('KEEP_ME', 'yes')
  runWindowsPowerShell('C:\\repo\\build.ps1', ['-OutputPath', 'out'])
  const [tool, args, options] = vi.mocked(execFileSync).mock.calls[0]!
  expect(tool).toBe('powershell.exe')
  expect(args).toEqual(['-NoProfile', '-File', 'C:\\repo\\build.ps1', '-OutputPath', 'out'])
  expect(Object.keys(options!.env!).filter(name => name.toUpperCase() === 'PSMODULEPATH')).toEqual([])
  expect(options!.env!.KEEP_ME).toBe('yes')
})
