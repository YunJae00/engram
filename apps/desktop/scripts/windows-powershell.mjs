import { execFileSync } from 'node:child_process'

export function runWindowsPowerShell(script, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PSMODULEPATH'))
  execFileSync('powershell.exe', ['-NoProfile', '-File', script, ...args], { stdio: 'inherit', windowsHide: true, env })
}
