export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024
export const ATTACHMENT_MAX_COUNT = 8
export const ATTACHMENT_ACCEPT = '.txt,.md,.csv,.tsv,.json,.log,.docx,.xlsx,.xlsm,.pptx,.pdf,.hwpx,.png,.jpg,.jpeg,.webp,.gif,.mp4,.webm'

export const IMAGE_ACCEPT = '.png,.jpg,.jpeg,.webp,.gif'
const attachedNames = (ids: readonly string[]): string => ids.map(id => id.slice(37)).filter(Boolean).join(', ')

export function typedText(text: string, ids: readonly string[] = []): string {
  const names = attachedNames(ids), note = `Attached: ${names}`
  if (!names) return text
  return text === names ? '' : text.endsWith(note) ? text.slice(0, -note.length).trimEnd() : text
}

export function withAttached(text: string, ids: readonly string[] = []): string {
  const names = attachedNames(ids)
  return names ? [typedText(text, ids), `Attached: ${names}`].filter(Boolean).join('\n\n') : text
}

export type AttachmentRefusal = 'name' | 'kind' | 'empty' | 'size' | 'count'

function attachmentRefusal(name: string, size: number): AttachmentRefusal | null {
  const extension = /\.[^.]+$/.exec(name)?.[0]?.toLowerCase()
  if (!name || name.length > 180 || /[/\\<>:"|?*]/.test(name) || Array.from(name).some(char => char.charCodeAt(0) < 32)) return 'name'
  if (!extension || !ATTACHMENT_ACCEPT.split(',').includes(extension)) return 'kind'
  if (!Number.isSafeInteger(size) || size <= 0) return 'empty'
  return size > ATTACHMENT_MAX_BYTES ? 'size' : null
}

export function splitBatch<T extends { name: string; size: number }>(files: readonly T[], held: number): { kept: T[]; refused: { name: string; why: AttachmentRefusal }[] } {
  const kept: T[] = [], refused: { name: string; why: AttachmentRefusal }[] = []
  for (const file of files) {
    const why = attachmentRefusal(file.name, file.size) ?? (held + kept.length >= ATTACHMENT_MAX_COUNT ? 'count' : null)
    if (why) refused.push({ name: file.name, why })
    else kept.push(file)
  }
  return { kept, refused }
}

const REFUSED = { name: 'The attachment filename is invalid.', kind: 'Attach text, PDF, Office documents, images, or MP4 and WebM videos.', empty: 'This file is empty.', size: 'Each attachment must be 20 MB or smaller.', count: `Attach up to ${ATTACHMENT_MAX_COUNT} files per message.` } as const

export function attachmentError(name: string, size: number): string | null {
  const refused = attachmentRefusal(name, size)
  return refused && REFUSED[refused]
}
