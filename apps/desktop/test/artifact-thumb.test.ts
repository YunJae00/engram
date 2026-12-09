import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(), path: '' }))
vi.mock('electron', () => ({
  app: {},
  shell: {},
  ipcMain: { removeHandler: vi.fn(), handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => fake.handlers.set(name, handler) },
  nativeImage: {
    createThumbnailFromPath: () => new Promise(() => {}),
    createFromPath: () => ({ isEmpty: () => false, getSize: () => ({ width: 1600, height: 900 }), resize: (size: { width: number; height: number }) => ({ toPNG: () => Buffer.from(`${size.width}x${size.height}`) }) }),
  },
}))
vi.mock('../src/main/file-work.js', async original => ({ ...await original<typeof import('../src/main/file-work.js')>(), findArtifact: async () => fake.path, previousVersions: async () => [] }))
import { registerArtifactIpc } from '../src/main/file-host.js'

it('reports a picture card size and thumbnail without waiting on the system thumbnail service', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'artifact-thumb-'))
  fake.path = join(folder, 'chart.png')
  await writeFile(fake.path, Buffer.alloc(2048))
  registerArtifactIpc({ cache: folder } as never)
  const info = await fake.handlers.get('artifact:info')!(null, 'chart.png') as { size: number; thumb: { data: Buffer; mime: string } }
  expect(info.size).toBe(2048)
  expect({ data: String(info.thumb.data), mime: info.thumb.mime }).toEqual({ data: '480x270', mime: 'image/png' })
})
