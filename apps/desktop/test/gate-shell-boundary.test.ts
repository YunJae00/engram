import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { REPO } from './helpers/repo.js'

const path = 'apps/desktop/src/renderer/src/components/'
const base = (name: string) => execFileSync('git', ['show', `origin/next:${path}${name}.tsx`], { cwd: REPO, encoding: 'utf8' })
const current = (name: string) => readFileSync(join(REPO, path, `${name}.tsx`), 'utf8')
const change = (text: string, from: string, to: string) => {
  expect(text).toContain(from)
  return text.replace(from, to)
}

it('the gate entry stays identical and the approval card changes only its exit-motion shell and keys', () => {
  expect(current('ThreadAsks')).toBe(base('ThreadAsks'))
  let expected = base('TaskApprovals')
  expected = change(expected, "import { DecisionCard } from './DecisionCard.js'\n", "import { DecisionCard } from './DecisionCard.js'\nimport { Leaving } from './Leaving.js'\n")
  expected = change(expected, 'if (!task || hidden) return null', 'if (!task || hidden) return <Leaving scope={botId} />')
  expected = change(expected, '    return (\n      <div className="chat-approval decision-stack">', '    return <Leaving scope={botId}>\n      <div key={`said-${task.id}`} className="chat-approval decision-stack">')
  expected = change(expected, '      </div>\n    )\n  }\n  const decide', '      </div>\n    </Leaving>\n  }\n  const decide')
  expected = change(expected, '  return (\n    <div className="chat-approval decision-stack" data-testid="task-approvals"', '  return <Leaving scope={botId}>\n    <div key={`asks-${task.id}`} className="chat-approval decision-stack" data-testid="task-approvals"')
  expected = change(expected, '      {pending.map((a) => a.url.startsWith(OWNER_CARD)', '      <Leaving scope={task.id}>{pending.map((a) => a.url.startsWith(OWNER_CARD)')
  expected = change(expected, '      ))}\n    </div>\n  )\n}', '      ))}</Leaving>\n    </div>\n  </Leaving>\n}')
  expect(current('TaskApprovals')).toBe(expected)
})
