import { expect, it, vi } from 'vitest'
import { absentAfter } from './helpers.js'

it('fails a negative check whose code never ran, before the check itself is read', async () => {
  const absent = vi.fn()
  await expect(absentAfter(() => 0, absent)).rejects.toThrow('never ran')
  await expect(absentAfter(async () => false, absent)).rejects.toThrow('never ran')
  expect(absent).not.toHaveBeenCalled()
})

it('reads the negative check once the code shows it ran, and fails when the check fails', async () => {
  const sprinkler = vi.fn()
  const watered: string[] = []
  const water = (bed: string): void => { watered.push(bed); if (bed === 'roses') sprinkler() }
  water('tulips')
  await absentAfter(() => watered.includes('tulips'), () => expect(sprinkler).not.toHaveBeenCalled())
  water('roses')
  await expect(absentAfter(() => watered.length === 2, () => expect(sprinkler).not.toHaveBeenCalled())).rejects.toThrow()
})
