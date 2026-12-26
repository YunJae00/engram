import { forgetFactText, installSkill, keepHowToTool, keepInMindTool, loadBotMemory, loadBots, PERSON_MEMORY, readBotTranscript, readRooms, readSkillsLedger, recordFacts, searchChatsTool, skillContentHash, skillSlug, syncPersonNote, withoutSecrets, type AgentTool, type VaultPaths } from 'core'
import { withAttached } from 'core/src/attached-names'
import { kindOf, replacedLines, unkeptLine } from 'core/src/bot-memory'
import { placeOf } from '../shared/place.js'

export function learningTools(paths: VaultPaths, channel: string, said: () => string, kept?: (added: number) => void): AgentTool[] {
  const at = placeOf(channel), botId = at?.botId ?? '', room = at && at.room !== at.botId ? at.room : undefined
  return [
    keepInMindTool({
      keep: async (facts, kind, scope, replaces = []) => {
        const clean = facts.map(fact => withoutSecrets(fact, said()))
        const own = scope === 'this bot' && !!botId
        const lines = async (id: string): Promise<string[]> => id ? (await loadBotMemory(paths, id)).facts.map(fact => fact.text) : []
        const [shared, mine] = [await lines(PERSON_MEMORY), await lines(botId)]
        const unkept = unkeptLine([...shared, ...mine], replaces)
        if (unkept !== undefined) throw new Error(`replaces names a line that is not kept: ${JSON.stringify(unkept)}. Copy the kept line it changes whole, or leave replaces out.`)
        const gone = replacedLines(shared, clean, replaces)
        for (const line of replacedLines(mine, clean, replaces)) await forgetFactText(paths, botId, line)
        const told = clean.map(text => ({ text, kind })), everyone = !own || gone.length > 0
        if (own && told.length) await recordFacts(paths, botId, told.map(line => ({ ...line, told: true as const })))
        if (everyone && told.length) await recordFacts(paths, PERSON_MEMORY, told)
        if (everyone) await syncPersonNote(paths, new Date(), gone)
        if (botId && clean.length) kept?.(clean.length)
        const now = async (id: string, told: boolean): Promise<string[]> => id ? (await loadBotMemory(paths, id)).facts.filter(fact => kindOf(fact) === kind && (!told || fact.told)).map(fact => fact.text) : []
        return [...new Set([...await now(PERSON_MEMORY, false), ...await now(botId, true)])]
      },
    }),
    keepHowToTool({
      save: async (name, draft) => {
        const ledger = await readSkillsLedger(paths)
        const named = name.replace(/^engram-/, '')
        const known = ledger[named]
        const slug = skillSlug(name) || skillContentHash(name).slice(0, 12)
        return installSkill(paths, known ? { slug: named, folder: known.folder, notes: [], source: 'turn' } : { slug: `learned--${slug}`, folder: 'Learned while working', notes: [], source: 'turn' }, { ...draft, body: withoutSecrets(draft.body, said()) })
      },
    }),
    searchChatsTool({
      chats: async () => Promise.all((room ? (await readRooms(paths)).filter(one => one.id === room) : await loadBots(paths)).map(async chat => ({
        name: chat.name,
        turns: (await readBotTranscript(paths, chat.id).catch(() => [])).filter(turn => !turn.error).map(turn => ({ role: turn.role, text: withAttached(turn.text, turn.attachments), at: turn.at })),
      }))),
    }),
  ]
}
