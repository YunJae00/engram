import { mkdir, mkdtemp, writeFile, symlink } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { expect, it } from 'vitest'
import { devInstructions } from '../src/main/dev-instructions.js'

const projectFile = (cwd: string) => devInstructions({ mode: 'review', cwd })

it('loads bounded project instructions without interpreting settings or escaping the workspace', async () => {
  await mkdir(resolve('tmp'), { recursive: true })
  const root = await mkdtemp(resolve('tmp/dev-guidance-'))
  expect(await projectFile(root)).toBe('')
  await writeFile(join(root, 'CLAUDE.md'), 'Run focused tests.')
  await mkdir(join(root, '.claude'))
  await writeFile(join(root, '.claude', 'CLAUDE.md'), 'Keep existing user edits.')
  await writeFile(join(root, '.claude', 'settings.json'), '{invalid executable settings}')
  const guidance = await projectFile(root)
  expect(guidance).toContain('Run focused tests.')
  expect(guidance).toContain('Keep existing user edits.')
  expect(guidance).not.toContain('executable settings')
  await writeFile(join(root, 'CLAUDE.md'), 'x'.repeat(65_537))
  await expect(projectFile(root)).rejects.toThrow('64 KB')
  const other = await mkdtemp(resolve('tmp/dev-guidance-link-'))
  await symlink(root, join(other, '.claude'), 'junction')
  await expect(projectFile(other)).rejects.toThrow('outside this workspace')
  await writeFile(join(root, 'CLAUDE.md'), 'Run focused tests.')
  expect(await devInstructions({ mode: 'plan', cwd: root })).toBe(`Plan and inspect only. Do not modify files, run mutating commands, or request write permissions.\n\n${guidance}`)
  expect(await devInstructions({ mode: 'full-access', cwd: other, loadProjectSettings: true })).toBe('')
})
