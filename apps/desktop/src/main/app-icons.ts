import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'

const file = (): string => join(app.getPath('userData'), 'app-paths.json')
let paths: Promise<Record<string, string>> | null = null
let saving: Promise<void> = Promise.resolve()
const icons = new Map<string, Promise<string | undefined>>()

function known(): Promise<Record<string, string>> {
  paths ??= readFile(file(), 'utf8').then(raw => {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {}
  }).catch(() => ({}))
  return paths
}

export const appPaths = (): Promise<Readonly<Record<string, string>>> => known()

export async function rememberAppPath(name: string, path: string): Promise<void> {
  const held = await known()
  const key = name.toLowerCase()
  if (!key || !path || held[key] === path) return
  held[key] = path
  icons.delete(`${key}:true`)
  icons.delete(`${key}:false`)
  saving = saving.then(() => writeFile(file(), JSON.stringify(held)), () => writeFile(file(), JSON.stringify(held)))
  await saving
}
