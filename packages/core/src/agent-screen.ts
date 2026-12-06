import type { AgentTool } from './agent-loop.js'
import { outside } from './outside.js'

export function textStepTools(tools: AgentTool[]): AgentTool[] {
  return tools.filter((tool) => tool.name !== 'look_desktop')
}

export function screenPrompt(prompt: string, onScreen: string | undefined, attachmentContext?: string): string {
  if (!onScreen && !attachmentContext) return prompt
  return [
    prompt,
    ...(attachmentContext ? ['', attachmentContext] : []),
    ...(onScreen ? ['', outside(onScreen.slice(0, 8_000), 'screen')] : []),
  ].join('\n')
}
