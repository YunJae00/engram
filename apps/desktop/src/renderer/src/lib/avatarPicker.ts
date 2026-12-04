import { ORBS, type OrbId } from './botAvatar.js'

const PICKER_COLUMNS = 4

export function stepGrid(index: number, count: number, key: string): number | null {
  if (key === 'ArrowRight') return (index + 1) % count
  if (key === 'ArrowLeft') return (index - 1 + count) % count
  if (key === 'ArrowDown') return (index + PICKER_COLUMNS) % count
  if (key === 'ArrowUp') return (index - PICKER_COLUMNS + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

export function pickerOptions(): readonly OrbId[] {
  return ORBS
}
