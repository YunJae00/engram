import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { userDataPath } from '../src/main/user-data.js'

const desktop = new URL('../', import.meta.url)

it('keeps the data folder and keychain name of installs made before the rename to Openus', () => {
  const builder = readFileSync(new URL('electron-builder.yml', desktop), 'utf8')
  expect(builder).toMatch(/^productName: Openus$/m)
  expect(builder).not.toMatch(/extraMetadata/)
  const pkg = JSON.parse(readFileSync(new URL('package.json', desktop), 'utf8')) as { name: string; productName?: string }
  expect(pkg.name).toBe('desktop')
  expect(pkg.productName).toBeUndefined()
  expect(userDataPath('/Users/me/Library/Application Support')).toBe(join('/Users/me/Library/Application Support', 'desktop'))
  expect(userDataPath('C:\\Users\\me\\AppData\\Roaming', 'D:\\custom')).toBe('D:\\custom')
})
