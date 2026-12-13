import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

it('the approval card keeps its base selection, input and hide rule unchanged, and the room and the list read who asks the person from the one roomAsk', () => {
  const card = source('../src/renderer/src/components/TaskApprovals.tsx')
  expect(card).toContain('task: tasks.filter((one) => one.botId === botId).at(-1) ?? null')
  expect(card).toContain([
    "  const hidden = !task || !['running', 'waiting', 'failed'].includes(task.state)",
    "    || (task.state === 'failed' && (failureShown || questionShown !== undefined))",
    "    || (!!task.question && answerText(task.question).trim() === answerText(questionShown ?? '').trim())",
    "    || (task.state === 'running' && !pending.length)",
    '    || awaitingEmployees(task)',
    '  const said = !pending.length || !!task?.question',
  ].join('\n'))
  expect(card).not.toMatch(/roomAsk|RoomAsk|heldQuestion/)
  const room = source('../src/renderer/src/views/RoomView.tsx')
  expect(room).toContain('const pin = roomPin(messages, busy, task, useReplied(task, messages), gate,')
  expect(room).toContain('<DecisionCards botId={room} task={task} ask={pin.slot} gate={gate} questionShown={pin.questionShown} failureShown={pin.failureShown} />')
  const choices = source('../src/renderer/src/components/DecisionCards.tsx')
  expect(choices).toContain('<ThreadAsks botId={botId} questionShown={questionShown} failureShown={failureShown} />')
  expect(choices.match(/<ThreadAsks /g)).toHaveLength(1)
  expect(room).not.toMatch(/<Choices |roomAsk\(/)
  const list = source('../src/main/rooms.ts')
  expect(list).toContain('asksPerson(roomAsk({')
  expect(list).not.toMatch(/gated\(one\.room\) \|\|/)
})
