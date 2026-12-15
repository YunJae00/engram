import { GROUP_MAX, GROUP_MIN } from '../../../../../../packages/core/src/group-shape.js'

export const groupPick = {
  ready: (picked: readonly string[]): boolean => picked.length >= GROUP_MIN && picked.length <= GROUP_MAX,
  toggle: (picked: string[], id: string): string[] => picked.includes(id) ? picked.filter(one => one !== id) : picked.length >= GROUP_MAX ? picked : [...picked, id],
}
