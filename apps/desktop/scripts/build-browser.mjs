import { fileURLToPath } from 'node:url'
import { runWindowsPowerShell } from './windows-powershell.mjs'

if (process.platform === 'win32') {
  runWindowsPowerShell(fileURLToPath(new URL('./build-browser.ps1', import.meta.url)), process.argv.slice(2))
}
