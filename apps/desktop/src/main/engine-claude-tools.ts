import { z, type ZodTypeAny } from 'zod'
import type { ToolSessionCall } from 'core'
import { inputSchemaOf } from './codex-tool-server.js'

interface JsonSchema {
  description?: string
  type?: string | string[]
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  enum?: unknown[]
  additionalProperties?: boolean | JsonSchema
  minimum?: number
  maximum?: number
  exclusiveMinimum?: number
  minLength?: number
  maxLength?: number
  pattern?: string
  minItems?: number
  maxItems?: number
  anyOf?: JsonSchema[]
}

function fieldOf(schema: JsonSchema): ZodTypeAny {
  if (schema.anyOf) {
    const choices = schema.anyOf.map(fieldOf)
    return choices.length > 1 ? z.union(choices as [ZodTypeAny, ZodTypeAny, ...ZodTypeAny[]]) : choices[0] ?? z.never()
  }
  if (schema.enum && schema.enum.length > 0) return z.enum(schema.enum.map(String) as [string, ...string[]])
  if (Array.isArray(schema.type)) return fieldOf({ anyOf: schema.type.map(type => ({ ...schema, type })) })
  switch (schema.type) {
    case 'string': {
      let value = z.string()
      if (schema.minLength !== undefined) value = value.min(schema.minLength)
      if (schema.maxLength !== undefined) value = value.max(schema.maxLength)
      if (schema.pattern !== undefined) value = value.regex(new RegExp(schema.pattern))
      return value
    }
    case 'number':
    case 'integer': {
      let value = schema.type === 'integer' ? z.number().int() : z.number()
      if (schema.minimum !== undefined) value = value.min(schema.minimum)
      if (schema.maximum !== undefined) value = value.max(schema.maximum)
      if (schema.exclusiveMinimum !== undefined) value = value.gt(schema.exclusiveMinimum)
      return value
    }
    case 'boolean':
      return z.boolean()
    case 'null':
      return z.null()
    case 'array': {
      let value = z.array(schema.items ? fieldOf(schema.items) : z.unknown())
      if (schema.minItems !== undefined) value = value.min(schema.minItems)
      if (schema.maxItems !== undefined) value = value.max(schema.maxItems)
      return value
    }
    case 'object':
      return schema.properties ? (schema.additionalProperties === false ? z.object(shapeOf(schema)).strict() : z.object(shapeOf(schema)).passthrough())
        : z.record(z.string(), typeof schema.additionalProperties === 'object' ? fieldOf(schema.additionalProperties) : z.unknown())
    default:
      return z.unknown()
  }
}

export function shapeOf(schema: object): Record<string, ZodTypeAny> {
  const { properties = {}, required = [] } = schema as JsonSchema
  const shape: Record<string, ZodTypeAny> = {}
  for (const [name, field] of Object.entries(properties)) {
    const type = fieldOf(field)
    const described = field.description ? type.describe(field.description) : type
    shape[name] = required.includes(name) ? described : described.optional()
  }
  return shape
}

export function toolSchema(argsSchema: object): ZodTypeAny {
  const schema = z.object(shapeOf(argsSchema))
  schema._zod.toJSONSchema = () => ({ $schema: undefined, ...inputSchemaOf(argsSchema) })
  return schema
}

export const TOOL_SERVER = 'engram'
export function allowedToolNames(tools: ToolSessionCall[]): string[] {
  return tools.map((tool) => `mcp__${TOOL_SERVER}__${tool.name}`)
}
