export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024
export const ATTACHMENT_MAX_COUNT = 8
export const ATTACHMENT_ACCEPT = '.txt,.md,.csv,.tsv,.json,.log,.docx,.xlsx,.xlsm,.pptx,.pdf,.hwpx,.png,.jpg,.jpeg,.webp,.gif,.mp4,.webm'

export const IMAGE_ACCEPT = '.png,.jpg,.jpeg,.webp,.gif'
export type AttachmentRefusal = 'name' | 'kind' | 'empty' | 'size' | 'count'

export function attachmentRefusal(name: string, size: number): AttachmentRefusal | null {
  const extension = /\.[^.]+$/.exec(name)?.[0]?.toLowerCase()
  if (!name || name.length > 180 || /[/\\<>:"|?*]/.test(name) || Array.from(name).some(char => char.charCodeAt(0) < 32)) return 'name'
  if (!extension || !ATTACHMENT_ACCEPT.split(',').includes(extension)) return 'kind'
  if (!Number.isSafeInteger(size) || size <= 0) return 'empty'
  return size > ATTACHMENT_MAX_BYTES ? 'size' : null
}

export const batchRefusal = (files: readonly { name: string; size: number }[], held: number): AttachmentRefusal | null =>
  held + files.length > ATTACHMENT_MAX_COUNT ? 'count' : files.map(file => attachmentRefusal(file.name, file.size)).find(Boolean) ?? null

const REFUSED = { name: 'The attachment filename is invalid.', kind: 'Attach text, PDF, Office documents, images, or MP4 and WebM videos.', empty: 'This file is empty.', size: 'Each attachment must be 20 MB or smaller.', count: `Attach up to ${ATTACHMENT_MAX_COUNT} files per message.` } as const

export function attachmentError(name: string, size: number): string | null {
  const refused = attachmentRefusal(name, size)
  return refused && REFUSED[refused]
}
