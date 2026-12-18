import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/api.js', () => ({ api: { chatAttachmentPreview: async () => ({}) } }))
const { inviteLinks } = await import('../src/renderer/src/components/InviteCard.js')
const { Answer } = await import('../src/renderer/src/components/Answer.js')
const { UserMessage } = await import('../src/renderer/src/components/ChatAttachment.js')

const link = 'openus://friend/WzIsInIiLCLtlZjrnowiLCLrj4TthqDrpqwiLCJxVzN4T2pf_S2w4ZFJ2Mm1MbllwNHRBNmhaMFNjMUJ1R2tWZkVpWGFNd05vIl0K-d.Xk3_aQ'
const code = 'engram://friend/OP0C5mXqPz7Rk0'

it('pulls every friend link out of the words, once each, and keeps the words around them in place', () => {
  expect(inviteLinks(`받았어요.\n\n${link}`)).toEqual({ text: '받았어요.', links: [link] })
  expect(inviteLinks(`이걸로 붙여 줘 ${code} 부탁해\n${code}`)).toEqual({ text: '이걸로 붙여 줘  부탁해', links: [code] })
  expect(inviteLinks('링크 없는 말이에요.')).toEqual({ text: '링크 없는 말이에요.', links: [] })
})

it('an answer with a friend link shows its words and one invite card with a copy button, and never the link text, also when the link is all it says', () => {
  const html = renderToStaticMarkup(createElement(Answer, { text: `됐어요, 하람 님이 보낸 걸 받았어요.\n\n${link}` }))
  expect(html).toContain('됐어요, 하람 님이 보낸 걸 받았어요.')
  expect(html.match(/data-testid="invite-card"/g)).toHaveLength(1)
  expect(html).toContain('data-testid="invite-copy"')
  expect(html).toContain('Copy it and send it to your friend.')
  expect(html).not.toContain('://friend/')
  expect(html).not.toContain('WzIsInIi')
  const alone = renderToStaticMarkup(createElement(Answer, { text: link }))
  expect(alone.match(/data-testid="invite-card"/g)).toHaveLength(1)
  expect(alone).not.toContain('bubble-msg-body')
})

it('a message I typed with a friend link in it shows my words and the card, never the token', () => {
  const html = renderToStaticMarkup(createElement(UserMessage, { text: `친구가 준 거야 ${code}`, lang: 'ko' }))
  expect(html).toContain('<span class="chat-user-text">친구가 준 거야</span>')
  expect(html.match(/data-testid="invite-card"/g)).toHaveLength(1)
  expect(html).not.toContain('OP0C5mXq')
  expect(html).not.toContain('Copy it and send it')
})
