import type { DeskPort } from '../src/main/desktop-agent.js'

const missing = (name: string) => () => { throw new Error(`${name} is not part of this test's desk`) }

export async function mockedDesk(): Promise<DeskPort> {
  const modules: Record<string, unknown>[] = []
  for (const load of [() => import('../src/main/desktop-access.js'), () => import('../src/main/desktop-control.js'), () => import('../src/main/desktop-host.js'), () => import('../src/main/desktop-quiet.js'), () => import('../src/main/work-preview.js'), () => import('../src/main/desktop-permission.js'), () => import('../src/main/desktop-permission-retry.js'), () => import('../src/main/desktop-permission-state.js'), () => import('../src/main/desktop-image.js'), () => import('../src/main/office-mac.js'), () => import('../src/main/desktop-sequence.js')]) modules.push(await load() as Record<string, unknown>)
  const take = (name: string): unknown => { for (const one of modules) { try { if (one[name] !== undefined) return one[name] } catch {} } return missing(name) }
  const host = take('DesktopHost') as { available(): boolean }, catalog = take('catalogHost') as () => { request(method: string, args: object): Promise<unknown> }
  const names = ['showWorkPreview', 'permissionFailure', 'retryOnPermission', 'permissionDenied', 'desktopImage', 'bindDesktopForLane', 'desktopBinding', 'desktopWindows', 'officeStartRefused', 'accessLiveDocument', 'desktopObservation', 'setDesktopHandoverReset', 'assertDesktopTurnNotStopped', 'actOnDesktop', 'desktopControlStatus', 'startDesktopControl', 'openDesktopApp', 'readControlledDesktop', 'withDesktopActivity', 'desktopSequence', 'quietControlName', 'quietSnapshot', 'quietPress', 'quietScan', 'quietSet', 'quietText', 'quietVerdict']
  return { ...Object.fromEntries(names.map(name => [name, take(name)])), available: () => host.available(), listApps: () => catalog().request('listApps', {}), volume: missing('volume'), permissionState: missing('permissionState') } as unknown as DeskPort
}
