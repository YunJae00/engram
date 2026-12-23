import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { REPO, repoSources } from './helpers/repo.js'

const product = (): [string, string][] => repoSources(['apps/desktop/src', 'packages/core/src'])

it('no product file posts to a model endpoint except the key-connection transport of the two AI connections', () => {
  const posting = product().filter(([, text]) => /\/v1\/messages|\/responses\b|questions: \{|type: 'choice'/.test(text)).map(([path]) => path).sort()
  expect(posting).toEqual(['apps/desktop/src/main/engine-direct.ts'])
  const check = readFileSync(join(REPO, 'apps/desktop/src/main/engine-direct.ts'), 'utf8')
  expect(check).not.toMatch(/decision|questions|choice/)
})

it('no product file asks a decision model for the next control', () => {
  expect(product().filter(([, text]) => /decideChoice|decidePage|decision-provider|desktop-quiet-do|page-do\.js/.test(text)).map(([path]) => path)).toEqual([])
})
