import { realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const USER_DATA_FOLDER = 'desktop'

export const userDataPath = (appData: string, override?: string): string => override || join(appData, USER_DATA_FOLDER)

function place(path: string): string {
  try { return realpathSync(path).toLowerCase() } catch { return resolve(path).toLowerCase() }
}

export function walkFolder(appData: string, override: string | undefined): string | undefined {
  if (!override || place(override) === place(userDataPath(appData))) return undefined
  const walk = join(override, 'walk')
  try { return statSync(walk).isDirectory() ? walk : undefined } catch { return undefined }
}
