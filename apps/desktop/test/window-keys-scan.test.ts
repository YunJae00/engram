import { expect, it } from 'vitest'
import { repoSources } from './helpers/repo.js'

const CHORDS_AND_ESCAPE_ONLY = [
  'apps/desktop/src/renderer/src/components/ComputerStatus.tsx',
  'apps/desktop/src/renderer/src/lib/useEscape.ts',
  'apps/desktop/src/renderer/src/list/ListWindow.tsx',
]
const WINDOW_KEYS = /\b(?:window|document)\.addEventListener\(\s*['"]key(?:down|press|up)['"]/

function windowKeyFiles(read: (file: string, text: string) => string = (_, text) => text): string[] {
  return repoSources(['apps/desktop/src/renderer']).filter(([file, text]) => WINDOW_KEYS.test(read(file, text))).map(([file]) => file).sort()
}

it('only Escape and modifier shortcuts listen on the whole window, so a key typed into the composer always lands in the composer', () => {
  expect(windowKeyFiles()).toEqual(CHORDS_AND_ESCAPE_ONLY)
})

it('a card that listens on the whole window for plain keys is caught, while a listener on its own element is not', () => {
  const planted = (file: string, text: string) => file.endsWith('components/Choices.tsx')
    ? `${text}\nwindow.addEventListener('keydown', pickByDigit)`
    : file.endsWith('components/DecisionCard.tsx') ? `${text}\ncard.addEventListener('keydown', move)` : text
  expect(windowKeyFiles(planted)).toEqual([...CHORDS_AND_ESCAPE_ONLY, 'apps/desktop/src/renderer/src/components/Choices.tsx'].sort())
})
