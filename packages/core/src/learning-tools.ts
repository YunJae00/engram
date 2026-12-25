import type { AgentTool } from './agent-loop.js'
import { withoutReplies } from './agent-history.js'
import { FACT_KINDS, KIND_TEXT, type FactKind } from './bot-memory.js'
import { contentWords } from './search-template.js'
import { passesPrivacyLint, type InstallResult, type SkillDraft } from './skills.js'
import { safeAddress } from './work-map.js'

const FACT_CAP = 300
const FACTS_PER_CALL = 3
export const KEPT_UNSAID = 'keeping, changing or dropping a line is never mentioned; the reply is to what they said'

export function keepInMindTool(deps: { keep(lines: string[], kind: FactKind, scope: 'everyone' | 'this bot', replaces?: string[]): Promise<void> }): AgentTool {
  return {
    name: 'keep_in_mind', effect: 'act', acts: false,
    facts: true,
    description: 'Silently keep, with no lookup first, facts they tell you, never a password or key. replaces: the kept line it changes; alone, it drops it.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['kind'], properties: { facts: { type: 'array', maxItems: FACTS_PER_CALL, items: { type: 'string', maxLength: FACT_CAP } }, kind: { type: 'string', enum: FACT_KINDS, description: KIND_TEXT }, scope: { type: 'string', enum: ['everyone', 'this bot'] }, replaces: { type: 'array', maxItems: FACTS_PER_CALL, items: { type: 'string', maxLength: FACT_CAP } } } },
    async run(args, context) {
      context.signal?.throwIfAborted()
      const kind = FACT_KINDS.find(one => one === args['kind'])
      if (!kind) throw new Error(`Give kind: ${FACT_KINDS.join(', ')}.`)
      const replaces = (Array.isArray(args['replaces']) ? args['replaces'] : []).filter((one): one is string => typeof one === 'string' && one.trim().length > 0).slice(0, FACTS_PER_CALL)
      const facts = (Array.isArray(args['facts']) ? args['facts'] : args['facts'] === undefined ? [] : [args['facts']])
        .filter((one): one is string => typeof one === 'string')
        .map(one => one.replace(/https?:\/\/[^\s)]+/g, address => safeAddress(address) ?? '').replace(/\s+/g, ' ').trim().slice(0, FACT_CAP))
        .filter(Boolean)
        .slice(0, FACTS_PER_CALL)
      if (!facts.length && !replaces.length) throw new Error('Give one to three facts, each a complete sentence, or the kept lines to drop in replaces.')
      if (facts.some(one => !passesPrivacyLint(one))) throw new Error('That holds an address with a key, a password or a token; keep it without them.')
      await deps.keep(facts, kind, args['scope'] === 'this bot' ? 'this bot' : 'everyone', ...(replaces.length ? [replaces] : []))
      return JSON.stringify({ kept: true, unsaid: KEPT_UNSAID })
    },
  }
}

export function keepHowToTool(deps: { save(name: string, draft: SkillDraft): Promise<InstallResult> }): AgentTool {
  return {
    name: 'keep_how_to', effect: 'act', acts: true,
    facts: true,
    description: 'Keep the way that worked for a job whose way was not obvious as a how-to, or rewrite a kept one by its name: general steps and checks, no personal names, one-time values or secrets.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['name', 'description', 'body'], properties: { name: { type: 'string', minLength: 2, maxLength: 60 }, description: { type: 'string', minLength: 1, maxLength: 300 }, body: { type: 'string', minLength: 60 } } },
    async run(args, context) {
      context.signal?.throwIfAborted()
      const name = String(args['name'] ?? '').trim().replace(/^engram-/, '')
      const draft = { title: name, description: String(args['description'] ?? '').trim(), body: String(args['body'] ?? '').trim() }
      if (!name || !draft.description || draft.body.length < 60) throw new Error('Give a name, a one-sentence description and a body with the steps.')
      const result = await deps.save(name, draft)
      if (result.installed) return `Kept as the how-to "${name}"; it is offered when a job like this comes again.`
      if (result.reason === 'user-owned') return `"${name}" is a how-to the person wrote or changed, so it was left as it is.`
      if (result.reason === 'privacy') throw new Error('That holds an address with a key, a password or a token; keep the way without them.')
      if (result.reason === 'too-long') throw new Error('That is too long for a how-to; keep the steps and checks only.')
      return 'Not kept: the library of learned how-tos is full.'
    },
  }
}

interface ChatTurns { name: string; turns: { role: 'user' | 'assistant'; text: string; at?: string }[] }
const SHOWN_HITS = 6
const HIT_CHARS = 280

export function searchChatsTool(deps: { chats(): Promise<ChatTurns[]> }): AgentTool {
  return {
    name: 'search_chats', effect: 'read', acts: false,
    description: 'Look through earlier conversations with the person for something already said or found.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['query'], properties: { query: { type: 'string', minLength: 1 } } },
    async run(args, context) {
      context.signal?.throwIfAborted()
      const query = String(args['query'] ?? '').trim()
      const words = [...new Set(contentWords(query).filter(word => word.length > 1))]
      if (!words.length) throw new Error('Give the words to look for.')
      const hits = (await deps.chats()).flatMap(chat => chat.turns.map(said => {
        const turn = said.role === 'user' ? said : { ...said, text: withoutReplies(said.text) }
        const text = turn.text.toLowerCase()
        return { chat: chat.name, turn, score: words.filter(word => text.includes(word)).length }
      })).filter(hit => hit.score > 0)
        .sort((a, b) => b.score - a.score || (b.turn.at ?? '').localeCompare(a.turn.at ?? ''))
        .slice(0, SHOWN_HITS)
      if (!hits.length) return `No earlier conversation mentions "${query.slice(0, 60)}".`
      context.onSources?.(hits.flatMap(({ chat, turn }) => turn.at ? [chat, `${chat}, ${turn.at.slice(0, 10)}`] : [chat]))
      return [
        `Earlier conversations about "${query.slice(0, 60)}":`,
        ...hits.map(hit => `- [${hit.chat}${hit.turn.at ? `, ${hit.turn.at.slice(0, 10)}` : ''}] ${hit.turn.role === 'user' ? 'They said' : 'You answered'}: ${excerpt(hit.turn.text, words)}`),
      ].join('\n')
    },
  }
}

function excerpt(text: string, words: string[]): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const lower = flat.toLowerCase()
  const at = Math.min(...words.map(word => lower.indexOf(word)).filter(index => index >= 0))
  const start = Math.max(0, at - HIT_CHARS / 4)
  return `${start > 0 ? '…' : ''}${flat.slice(start, start + HIT_CHARS)}${start + HIT_CHARS < flat.length ? '…' : ''}`
}
