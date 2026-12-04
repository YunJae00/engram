import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { changeHunks, undoChangeHunk } from 'core'
import { devEditPreview } from './dev-edit.js'
import type { DevFileReview } from '../shared/developers.js'
import { devTaskFileReview } from './dev-baseline.js'

export async function devUndoTaskHunk(root: string, id: string, cwd: string, path: string, fingerprint: string, index: number, backupRoot: string): Promise<{ review: DevFileReview; backup: string }> {
  return undoReview(cwd, await devTaskFileReview(root, id, cwd, path), fingerprint, index, backupRoot)
}

async function undoReview(cwd: string, review: DevFileReview, fingerprint: string, index: number, backupRoot: string): Promise<{ review: DevFileReview; backup: string }> {
  const path = review.path
  if (review.readOnly) throw new Error('This preview cannot safely restore file identity. Ask the agent to review this change instead.')
  if (review.fingerprint !== fingerprint) throw new Error('The file changed after this preview. Refresh before discarding anything.')
  const content = undoChangeHunk(review.before, review.after, index)
  const preview = await devEditPreview(cwd, 'Write', { file_path: path, content })
  if (!preview || preview.before !== review.after) throw new Error('The file changed while preparing this action. Refresh the review.')
  const info = await stat(preview.path)
  await mkdir(backupRoot, { recursive: true })
  const backup = join(backupRoot, `${randomUUID()}.json`)
  await writeFile(backup, JSON.stringify({ path: preview.path, before: review.after, at: new Date().toISOString() }), { flag: 'wx', mode: 0o600 })
  if (await readFile(preview.path, 'utf8') !== review.after) throw new Error('The file changed before writing. Nothing was discarded.')
  const pending = `${preview.path}.${randomUUID()}.review`
  await writeFile(pending, content, { flag: 'wx', mode: info.mode })
  await rename(pending, preview.path)
  const next = { ...review, after: content, fingerprint: createHash('sha256').update(review.before).update('\0').update(content).digest('hex'), hunks: changeHunks(review.before, content) }
  return { review: next, backup }
}
