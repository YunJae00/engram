import { DECAY_LEVELS } from '../schema.js'
import type { JobKind } from './prompts.js'

interface Schema {
  description?: string
  type?: string | string[]
  enum?: unknown[]
  items?: Schema
  properties?: Record<string, Schema>
  required?: string[]
}

const text: Schema = { type: 'string' }
const maybe: Schema = { type: ['string', 'null'] }
const flag: Schema = { type: 'boolean' }
const list = (items: Schema): Schema => ({ type: 'array', items })
const object = (properties: Record<string, Schema>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
const cards = (kind: string, targets: Schema = list(text)) => object({ cards: list(object({ cardType: { type: 'string', enum: [kind] }, targets, rationale: text, proposed: text })) })

export const JOB_SCHEMAS: Record<JobKind, Schema> = {
  J1: object({ type: text, decay: { type: 'string', enum: [...DECAY_LEVELS] }, body: text, happened_at: maybe, valid_until: maybe, salience: { type: 'string', enum: ['high', 'normal'] }, triggers: { type: ['array', 'null'], items: text }, open_loop: flag, due_at: maybe }),
  J2: object({ links: list(object({ id: text, reason: text })) }),
  J3: cards('conflict'),
  J4: cards('supersede', { ...list(text), description: 'Ids of the old notes the replacement retires; never the note that says what is true now.' }),
  J5: cards('stale'),
  J6: object({ estimates: list(object({ id: text, happened_at: text })) }),
  J7: object({ ...cards('merge').properties, aliases: list(list(text)) }),
  J8: object({ written: flag, start: text, todo: list(object({ label: text, step: text })), upcoming: list(object({ title: text, when: text })), review: list(object({ title: text, why: text })) }),
  J9: object({ title: text, bullets: list(text) }),
  J10: object({ written: flag, accumulated: list(text), cooling: list(object({ title: text, why: text })), orphans: list(object({ title: text, where: text })) }),
  J11: object({ notes: list(object({ title: text, body: text, corrects: flag })) }),
  J12: object({ verdict: { type: 'string', enum: ['resolve', 'keep-both', 'escalate'] }, winner: maybe, reason: text }),
  J13: object({ closures: list(object({ loop: text, closed_by: text, reason: text })) }),
}

function typeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value === 'number' && Number.isInteger(value) ? 'integer' : typeof value
}

function conforms(value: unknown, schema: Schema): boolean {
  const kind = typeOf(value)
  if (schema.enum && !schema.enum.includes(value)) return false
  if (schema.type && ![schema.type].flat().includes(kind) && !(kind === 'integer' && [schema.type].flat().includes('number'))) return false
  if (kind === 'array') return (value as unknown[]).every((item) => !schema.items || conforms(item, schema.items))
  if (kind !== 'object' || !schema.properties) return true
  const fields = value as Record<string, unknown>
  const properties = schema.properties
  return (schema.required ?? []).every((key) => key in fields) && Object.entries(fields).every(([key, item]) => key in properties && conforms(item, properties[key]!))
}

export function readReply<T>(kind: JobKind, result: string): T {
  const value: unknown = JSON.parse(result)
  if (!conforms(value, JOB_SCHEMAS[kind])) throw new Error(`${kind}: the reply does not match its schema`)
  return value as T
}
