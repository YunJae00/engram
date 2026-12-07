import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO = fileURLToPath(new URL('../../../../', import.meta.url))
export const repoName = (path: string): string => relative(REPO, path).split(sep).join('/')
export const repoSources = (dirs: string[]): [string, string][] => dirs.flatMap(dir => readdirSync(join(REPO, dir), { recursive: true, encoding: 'utf8' })
  .filter(file => /\.tsx?$/.test(file)).map(file => join(REPO, dir, file)).map(path => [repoName(path), readFileSync(path, 'utf8')] as [string, string]))
