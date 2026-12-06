import type { AgentTool, ApprovalRule } from 'core'

export function standingApprovalsTool(store: { list(): Promise<ApprovalRule[]>; forget(fingerprint: string): Promise<void> }): AgentTool {
  return {
    name: 'standing_approvals',
    facts: true,
    description: 'List the sites where the person chose to always allow a post or press, or forget every one for a site so it asks again. Never adds an approval.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['action'], properties: { action: { type: 'string', enum: ['list', 'forget'] }, site: { type: 'string' } } },
    async run(args) {
      const rules = await store.list()
      if (args['action'] === 'list') return JSON.stringify({ allowed: rules.map(rule => ({ site: rule.host, since: rule.createdAt.slice(0, 10) })) })
      if (args['action'] !== 'forget') throw new Error('action is "list" or "forget".')
      const site = typeof args['site'] === 'string' ? args['site'].trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '') : ''
      const mine = rules.filter(rule => rule.host.replace(/^www\./, '') === site)
      if (!site || !mine.length) throw new Error('No standing approval for that site; call standing_approvals with action "list" for the sites.')
      for (const rule of mine) await store.forget(rule.fingerprint)
      return JSON.stringify({ forgotten: site, count: mine.length })
    },
  }
}
