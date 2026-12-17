import { appendBotTurn, type VaultPaths } from 'core'
import { enqueue, finish, inboxTurnKey, openItems, withoutSecrets } from 'core'
import type { ChatRequestDto } from '../src/shared/types.js'

export const acceptor = (paths: VaultPaths, running: 'user' | 'scheduled' = 'user') => ({
  running: () => ({ kind: running }),
  accept: async (request: ChatRequestDto, aside: boolean) => {
    const added = await enqueue(paths, { botId: request.botId, kind: 'user', text: request.message, ...(request.turn ? { turn: request.turn } : {}), ...(request.attachments?.length ? { request: { attachments: request.attachments } } : {}) })
    if (!added.ok) throw new Error(added.reason)
    await appendBotTurn(paths, request.botId, { role: 'user', text: withoutSecrets(request.message, request.message), at: added.item.createdAt, ...(request.attachments?.length ? { attachments: request.attachments } : {}), ...(request.turn ? { turn: request.turn } : {}), ...(aside ? { aside: true } : {}), inbox: added.item.id, key: inboxTurnKey(added.item.id) })
    return { queued: true, id: added.item.id, started: Promise.resolve(), done: Promise.resolve() }
  },
  read: async (botId: string, id: string) => { await finish(paths, botId, id, 'done') },
})
export const waitingWords = async (paths: VaultPaths, botId: string): Promise<string[]> => (await openItems(paths, botId)).filter(item => item.kind === 'user' && item.state === 'queued').map(item => item.text)
