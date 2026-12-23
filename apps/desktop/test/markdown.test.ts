import { describe, expect, it } from 'vitest'
import * as markdown from '../src/renderer/src/markdown.js'
import { drawnBubbles, withFiles, staleLinks, linkedFiles, laterFiles, restatedAnswers, answerFiles, answerHtml, answerText } from '../src/renderer/src/markdown.js'
import { displayTaskAnswer, type ThreadLang } from '../src/renderer/src/lib/threadLang.js'

const answerBubbles = (text: string) => drawnBubbles({ text }, 'en')
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const sameAsShown = (bubbles: string[], shownText: string) => bubbles.every(Boolean) && new RegExp('^' + bubbles.map(escapeRegExp).join('\\n(?:[ \\t]*\\n)+') + '$').test(shownText.trim())
const shown = (message: { text: string; files?: { name: string; href: string }[] }, lang: ThreadLang) => answerText(displayTaskAnswer(withFiles(message), lang))

describe('answerHtml', () => {
  it('renders escaped paragraphs and numbered choices while keeping code escapes literal', () => {
    const text = String.raw`Today is empty.\n\n1) Draft items\n2) Enter actual hours\n\nWhich option?`
    const html = answerHtml(text)
    expect(html).toContain('<ol>')
    expect(html).toContain('<li>Draft items</li>')
    expect(html).not.toContain(String.raw`\n`)
    expect(answerHtml('```markdown\n' + text + '\n```')).not.toContain(String.raw`\n`)
    expect(answerText('```markdown\n' + text + '\n```')).toBe('Today is empty.\n\n1) Draft items\n2) Enter actual hours\n\nWhich option?')
    expect(answerHtml('```js\n' + String.raw`const text = 'first\n\nsecond'` + '\n```')).toContain(String.raw`first\n\nsecond`)
  })
  it('removes only bare source links represented by a clickable source chip', () => {
    const urls = ['https://example.com/']
    expect(answerHtml('Done.\n\nhttps://example.com', urls)).not.toContain('<a')
    expect(answerHtml('[https://example.com](https://example.com)', urls)).not.toContain('<a')
    expect(answerHtml('[Read the details](https://example.com)', urls)).toContain('<a')
    expect(answerHtml('Source: https://example.com', urls)).toContain('Source:')
    expect(answerHtml('https://example.com/another', urls)).toContain('<a')
    expect(answerHtml('```\nhttps://example.com\n```', urls)).toContain('https://example.com')
    expect(answerHtml('https://example.com')).toContain('<a')
  })
  it('unwraps an answer the model fenced as ```markdown', () => {
    const html = answerHtml('```markdown\n* first point\n* second point\n```')
    expect(html).toContain('<li>')
    expect(html).not.toContain('<pre>')
  })

  it('unwraps mid-stream, before the closing fence has arrived', () => {
    expect(answerHtml('```markdown\n* first point')).toContain('<li>')
  })

  it('leaves a real code block alone', () => {
    const html = answerHtml('Here is how:\n\n```ts\nconst a = 1\n```')
    expect(html).toContain('<pre>')
  })

  it('keeps a standalone code fence and its indentation with a copy action', () => {
    const html = answerHtml('```python\nif ready:\n    run()\n```')
    expect(html).toContain('language-python')
    expect(html).toContain('    run()')
    expect(html).toContain('data-copy-code="true"')
  })

  it('dedents an indented answer so prose stays prose', () => {
    const html = answerHtml('    We decided to split the worker.\n    It works now.')
    expect(html).not.toContain('<pre>')
    expect(html).toContain('We decided')
  })

  it('keeps single tildes in ranges literal and still strikes through double tildes', () => {
    const range = answerHtml('4개 후보(11/17~11/20) 중 2~3개만')
    expect(range).not.toContain('<del>')
    expect(range).toContain('11/17~11/20')
    expect(range).toContain('2~3개만')
    expect(answerHtml('~~취소~~')).toContain('<del>취소</del>')
    expect(answerHtml('~~~\nconst a = 1\n~~~')).toContain('<code>const a = 1')
    const ranges = ['2~3개', '10~15만원', '오전~오후', '월~금', '9시~12시 / 14시~18시', '3~4명', '약 ~5분', '30%~40%']
    for (const text of ranges) {
      expect(answerHtml(text), text).not.toContain('<del>')
      expect(answerHtml(text), text).toContain(text)
    }
    const line = '회의는 11/17~11/20, 2~3개, 10~15만원, 월~금 9시~12시 / 14시~18시, 3~4명, 30%~40%'
    expect(answerHtml(line)).not.toContain('<del>')
    expect(answerHtml(line)).toContain(line)
    const bold = answerHtml('**11/17~11/20**')
    expect(bold).toContain('<strong>11/17~11/20</strong>')
    expect(bold).not.toContain('<del>')
    const code = answerHtml('`a~b~c`')
    expect(code).toContain('<code>a~b~c</code>')
    expect(code).not.toContain('<del>')
    const mixed = answerHtml('~~취소된 일정~~ 대신 11/17~11/20, 2~3개')
    expect(mixed).toContain('<del>취소된 일정</del>')
    expect(mixed.match(/<del>/g)).toHaveLength(1)
    expect(mixed).toContain('11/17~11/20, 2~3개')
    expect(answerHtml('~~취소된 일정~~')).toContain('<del>취소된 일정</del>')
    expect(answerHtml('~~~\nconst a = 1\n~~~')).not.toContain('<del>')
  })
  it('closes bold after punctuation when a Korean particle follows', () => {
    const two = answerHtml('**받은 편지함(inbox)**과 **보낸 편지함(sent)**을 요약')
    expect(two.match(/<strong>/g)).toHaveLength(2)
    expect(two).toContain('<strong>받은 편지함(inbox)</strong>과')
    expect(two).not.toContain('**')
    const quoted = answerHtml('**"시스템 설정 → 손쉬운 사용"**에서 허용')
    expect(quoted).toContain('<strong>&quot;시스템 설정 → 손쉬운 사용&quot;</strong>에서')
    expect(quoted).not.toContain('**')
    expect(answerHtml('`**a)**과`')).toContain('<code>**a)**과</code>')
    expect(answerHtml('```\n**a)**과\n```')).toContain('**a)**과')
    expect(answerHtml('**bold**, text')).toBe('<p><strong>bold</strong>, text</p>\n')
    expect(answerHtml('\\*\\*a)\\*\\*과')).toBe('<p>**a)**과</p>\n')
    const partly = answerHtml('**a)\\**과')
    expect(partly).not.toContain('<em>')
    expect(partly).not.toContain('<strong>')
  })

  it('keeps single newlines as line breaks outside code', () => {
    const count = (s: string, sub: string) => s.split(sub).length - 1
    const html = answerHtml(Array.from({ length: 30 }, (_, i) => `${i + 1} – item ${i + 1}`).join('\n'))
    expect(count(html, '<br>')).toBe(29)
    expect(count(html, '<p>')).toBe(1)
    const code = answerHtml('```\nfirst line\nsecond line\n```')
    expect(code).not.toContain('<br>')
    expect(code).toContain('first line\nsecond line')
    const paragraphs = answerHtml('a\n\nb')
    expect(count(paragraphs, '<p>')).toBe(2)
    expect(paragraphs).not.toContain('<br>')
    expect(answerHtml('https://example.com\nhttps://example.com', ['https://example.com/'])).not.toContain('<a')
  })
})

describe('found items and suggested replies', () => {
  const table = '| Company | Size | Deadline |\n| --- | --- | --- |\n| [AhnLab](https://example.com/a) | Mid-size | Oct 25 |\n| Kyowon | Mid-size |  |'

  it('draws every table one way: a scrolling box around the table, short cells kept on one line, number columns set to the right', () => {
    const html = answerHtml(`Found these:\n\n${table}`)
    expect(html).not.toMatch(/answer-card|<dl>|<dt>/)
    expect(html.match(/<div class="answer-table" tabindex="0"><table>/g)).toHaveLength(1)
    expect(html).toContain('<td data-cell="short"><a data-short="true" target="_blank" rel="noopener noreferrer" href="https://example.com/a">AhnLab</a></td>')
    expect(html).toContain('<th data-cell="short">Deadline</th>')
    const prices = answerHtml('| 품목 | 값 | 받는 날 | 메모 |\n|---|---|---|---|\n| 원목 선반 | 48,500원 | 4/2(목)→4/5(일) | 벽에 다는 못은 따로 사야 하고 조립에 이십 분쯤 걸려요 |\n| 철제 선반 | 1,203,900원 | 4/9(목) | [가구살림](https://shop.example/steel-rack) |')
    expect(prices).toContain('<td data-cell="short" data-num="true">48,500원</td>')
    expect(prices).toContain('<td data-cell="short" data-num="true">1,203,900원</td>')
    expect(prices).toContain('<td data-cell="short">4/2(목)→4/5(일)</td>')
    expect(prices).toContain('<td>벽에 다는 못은 따로 사야 하고 조립에 이십 분쯤 걸려요</td>')
    expect(prices).toContain('<th data-cell="short" data-num="true">값</th>')
    expect(answerHtml('| a | b |\n|---|:-:|\n| https://very.long.example/path/that/never/breaks/anywhere/at/all | 7 |')).toMatch(/<td data-cell="short"><a [^>]*href=[^>]+>https:\/\/very\.long[^<]+<\/a><\/td><td data-cell="short" align="center">7<\/td>/)
    expect(answerHtml('| Day | Hours |\n| --- | --- |\n| Mon | 8 |')).toContain('<div class="answer-table" tabindex="0"><table>')
  })

  it('draws a task list with a drawn box and no native input, a code block with one copy button named from the catalog, and marks short links', () => {
    const tasks = answerHtml('- [x] 물 주기\n- [ ] 분갈이')
    expect(tasks).not.toContain('<input')
    expect(tasks.match(/class="answer-check"/g)).toHaveLength(2)
    expect(tasks.match(/data-checked="true"/g)).toHaveLength(1)
    const code = answerHtml('```sh\nls -la\n```')
    expect(code).toMatch(/^<div class="answer-code"><div class="answer-code-head"><button type="button" data-copy-code="true" aria-label="[^"]+" title="[^"]+"><svg[^>]*aria-hidden="true">.*<\/svg><\/button><\/div><pre><code class="language-sh">ls -la\n<\/code><\/pre>/)
    expect(code.match(/<button/g)).toHaveLength(1)
    expect(answerHtml('[약사회 목록](https://pharm.example/duty)')).toContain('<a data-short="true" target="_blank" rel="noopener noreferrer" href="https://pharm.example/duty">')
    expect(answerHtml('[이 문장은 스무 글자를 넘는 꽤 긴 링크 글이에요](https://pharm.example/duty)')).toContain('<a target="_blank" rel="noopener noreferrer" href="https://pharm.example/duty">')
  })

  it('keeps a comparison of three or more rows as one table, with the source link of every row', () => {
    const html = answerHtml('세 도시 날씨예요.\n\n| 도시 | 날씨 | 기온 | 출처 |\n|---|---|---|---|\n| 서울 | 구름많음 | 13.1°C | [네이버 날씨](https://weather.naver.com/today/09) |\n| 부산 | 비 | 14.0°C | [네이버 날씨](https://weather.naver.com/today/08) |\n| 제주 | 흐림 | 15.6°C | [네이버 날씨](https://weather.naver.com/today/14) |')
    expect(html.match(/<table>/g)).toHaveLength(1)
    expect(html).not.toContain('answer-card')
    expect(html.match(/<tr>/g)).toHaveLength(4)
    for (const city of ['서울', '부산', '제주']) expect(html).toContain(`<td data-cell="short">${city}</td>`)
    expect(html.match(/<a data-short="true" target="_blank" rel="noopener noreferrer" href="https:\/\/weather\.naver\.com\/today\/\d+"/g)).toHaveLength(3)
  })

  it('never draws a replies block, and the renderer has no reply list', () => {
    const text = 'Done.\n\n```replies\n- Show only open ones\n2. Add to my calendar\nApply to the first\nOne too many\n```'
    expect(answerBubbles(text)).toEqual(['Done.'])
    expect(answerText(text)).toBe('Done.')
    expect(answerHtml(text)).not.toContain('Show only open ones')
    expect(answerText('Done.\n\n```replies\n- Show')).toBe('Done.')
    expect(answerBubbles('Done.\n\n```replies\n- Show')).toEqual(['Done.'])
    expect(Object.keys(markdown).filter(name => /repl/i.test(name))).toEqual([])
  })
})

describe('an answer is one card', () => {
  it('keeps reliable localized suggestions without splitting code or reply fences', () => {
    expect(drawnBubbles({ text: '찾았어요.' }, 'ko')).toEqual(['찾았어요.'])
    expect(drawnBubbles({ text: 'Done.' }, 'en')).toEqual(['Done.'])
    expect(drawnBubbles({ text: 'Please sign in or complete the check in the open page, then tell me when it is done.' }, 'ko')).toEqual(['Please sign in or complete the check in the open page, then tell me when it is done.'])
    expect(drawnBubbles({ text: 'Done.' }, 'en').join('')).not.toMatch(/Tell me more|Summarize/)
    expect(drawnBubbles({ text: 'Done.\n```replies\nMore\nMore\n```' }, 'en')).toEqual(['Done.'])
    expect(answerBubbles('~~~js\na\n\nb\n~~~')).toEqual(['~~~js\na\n\nb\n~~~'])
    expect(answerBubbles('Done.\n\nDetails.\n```replies\nMore\n\n```')).toEqual(['Done.\n\nDetails.'])
  })
  it('never splits an answer, however many blank lines it holds', () => {
    const many = Array.from({ length: 9 }, (_, n) => `Paragraph ${n + 1}.`).join('\n\n\n')
    expect(answerBubbles(many)).toEqual([many])
    expect(answerBubbles('연못은 얼었어요.\n\n오리는 남쪽 둑에 있어요.\n\n먹이는 주지 마세요.\n\n원하시면 사진도 찾아 드릴게요.')).toHaveLength(1)
    expect(answerBubbles('Found 3 ferries.\n\n| Boat | Leaves |\n|---|---|\n| Gull | 07:40 |\n\nThe last one is at dusk.')).toEqual(['Found 3 ferries.\n\n| Boat | Leaves |\n|---|---|\n| Gull | 07:40 |\n\nThe last one is at dusk.'])
    expect(answerBubbles('```\na\n\n\nb\n```')).toEqual(['```\na\n\n\nb\n```'])
    expect(answerBubbles('두 곳은 일요일에도 열어요.\n\n- 망원 11시\n- 연남 10시')).toEqual(['두 곳은 일요일에도 열어요.\n\n- 망원 11시\n- 연남 10시'])
    expect(answerBubbles('````md\n```\ninner\n\n```\n\nstill code\n````\n\nAfter.')).toEqual(['````md\n```\ninner\n\n```\n\nstill code\n````\n\nAfter.'])
    expect(answerBubbles('Just one line.')).toEqual(['Just one line.'])
    expect(answerBubbles('Tide table [1]\n---\nlow at noon')).toEqual(['Tide table [1]\n---\nlow at noon'])
    expect(answerBubbles('Done.\n\n\n')).toEqual(['Done.'])
    expect(answerBubbles('')).toEqual([])
  })
  it('keeps a reply written without a blank line as one bubble, and still draws its table and its list under the lead', () => {
    const table = 'Three ferries run today.\n| Boat | Leaves |\n|---|---|\n| Gull | 07:40 |\n| Heron | 12:10 |'
    expect(answerBubbles(table)).toEqual([table])
    expect(answerHtml(table)).toContain('<p>Three ferries run today.</p>')
    expect(answerHtml(table)).toContain('<table>')
    const list = 'The shed is tidy now.\n- 6 oars\n- 4 life vests'
    expect(answerBubbles(list)).toEqual([list])
    expect(answerHtml(list)).toMatch(/<p>The shed is tidy now\.<\/p>\s*<ul>/)
    const lines = 'Low tide is at noon.\nThe pier opens an hour before.'
    expect(answerBubbles(lines)).toEqual([lines])
    expect(answerHtml(lines)).toContain('Low tide is at noon.<br>The pier opens an hour before.')
  })

  it('shows one card for a file the reply links by an earlier save, and the reply reads as written with its own link', () => {
    const old = '0a1b2c3d-1111-2222-3333-444455556666-ferries.docx', now = '9f8e7d6c-1111-2222-3333-444455556666-ferries.docx'
    const text = `The ferry timetable is in [ferries.docx](engram-artifact:${old}).\n\n[ferries.docx](engram-artifact:${old})`
    const message = { role: 'assistant', text, files: [{ name: 'ferries.docx', href: now, replaces: [old] }] }
    const shown = withFiles(message)
    expect(message.text).toBe(text)
    expect(shown).toBe(`${text}\n\n[ferries.docx](engram-artifact:${now})`)
    expect(staleLinks(message)).toBe(old)
    const drawn = answerBubbles(shown).map(bubble => answerFiles(bubble, staleLinks(message)))
    expect(drawn.flatMap(bubble => bubble.files)).toEqual([{ id: now, name: 'ferries.docx' }])
    expect(drawn.map(bubble => bubble.text).join('\n\n')).toContain(text)
    expect(linkedFiles([message])).toBe(now)
    expect(answerHtml(drawn[0]!.text)).toContain(`href="engram-artifact:${old}"`)
    expect(answerHtml(drawn[0]!.text)).not.toContain(now)
  })

  it('draws no card for a note the reply links after it was rewritten twice, and changes no address in the reply', () => {
    const id = (n: number) => `1234abcd-0000-4000-8000-00000000000${n}-pruning notes.md`, link = (n: number) => `[pruning notes.md](engram-artifact:${encodeURIComponent(id(n))})`
    const text = `Roses first: ${link(1)}\nThen the plum tree: ${link(2)}\n\n| tree | month |\n|---|---|\n| plum | February |`
    const message = { role: 'assistant', text, files: [{ name: 'pruning notes.md', href: encodeURIComponent(id(3)), replaces: [encodeURIComponent(id(1)), encodeURIComponent(id(2))] }] }
    const drawn = answerBubbles(withFiles(message)).map(bubble => answerFiles(bubble, staleLinks(message)))
    expect(drawn.map(bubble => bubble.text).join('\n\n').trimEnd()).toBe(text)
    expect(drawn.flatMap(bubble => bubble.files)).toEqual([{ id: id(3), name: 'pruning notes.md' }])
    expect(answerFiles(withFiles(message)).files.map(file => file.id)).toEqual([id(1), id(2), id(3)])
    expect(staleLinks({ text })).toBe('')
  })

  it('keeps file cards under the one answer card, one card per file', () => {
    const card = (name: string) => `[${name}](engram-artifact:0a1b2c3d-1111-2222-3333-444455556666-${name})`
    const words = 'The tide chart is ready.\n\nLow water is marked in blue.'
    const shown = withFiles({ text: words, files: [{ name: 'tides.xlsx', href: '0a1b2c3d-1111-2222-3333-444455556666-tides.xlsx' }, { name: 'tides.pdf', href: '0a1b2c3d-1111-2222-3333-444455556666-tides.pdf' }] })
    expect(shown).toBe(`${words}\n\n${card('tides.xlsx')}\n\n${card('tides.pdf')}`)
    expect(withFiles({ text: words })).toBe(words)
    expect(withFiles({ text: words, files: [] })).toBe(words)
    const bubbles = answerBubbles(shown)
    expect(bubbles).toEqual([`${words}\n\n${card('tides.xlsx')}\n\n${card('tides.pdf')}`])
    expect(answerFiles(bubbles[0]!)).toEqual({ text: `${words}\n\n`, files: [{ id: '0a1b2c3d-1111-2222-3333-444455556666-tides.xlsx', name: 'tides.xlsx' }, { id: '0a1b2c3d-1111-2222-3333-444455556666-tides.pdf', name: 'tides.pdf' }] })
    expect(answerBubbles(card('tides.pdf'))).toEqual([card('tides.pdf')])
    const written = { role: 'assistant', text: `Here it is.\n\n${card('tides.pdf')}`, files: [{ name: 'tides.pdf', href: '0a1b2c3d-1111-2222-3333-444455556666-tides.pdf' }] }
    expect(answerBubbles(withFiles(written)).flatMap(bubble => answerFiles(bubble).files)).toEqual([{ id: '0a1b2c3d-1111-2222-3333-444455556666-tides.pdf', name: 'tides.pdf' }])
    expect(linkedFiles([written, { role: 'assistant', text: 'And the sheet.', files: [{ name: 'tides.xlsx', href: '0a1b2c3d-1111-2222-3333-444455556666-tides.xlsx' }] }])).toBe('0a1b2c3d-1111-2222-3333-444455556666-tides.pdf\n0a1b2c3d-1111-2222-3333-444455556666-tides.xlsx')
    expect(laterFiles([{ role: 'assistant', text: 'First pass.', files: [{ name: 'tides.pdf', href: '0a1b2c3d-1111-2222-3333-444455556666-tides.pdf' }] }, { role: 'assistant', text: 'Second pass.', files: [{ name: 'tides.pdf', href: '0a1b2c3d-1111-2222-3333-444455556666-tides.pdf' }] }])).toEqual(['0a1b2c3d-1111-2222-3333-444455556666-tides.pdf', ''])
  })
})

describe('files an answer made', () => {
  it('keeps malformed links when another file has a valid card', () => {
    const broken = '[Broken](engram-artifact:%ZZ)'
    const result = answerFiles(`[Sheet](engram-artifact:draft.xlsx)\n${broken}`)
    expect(result.text).toBe(broken)
    expect(result.files).toEqual([{ id: 'draft.xlsx', name: 'draft.xlsx' }])
  })
  it('turns a line that is only a file link into a card and keeps links inside sentences', () => {
    const sheet = '599c52d8-db2c-c91a-4bd4-ea0bbe13862e-2026-10-21_draft.xlsx'
    const text = `Made the draft. [Get the sheet](engram-artifact:${encodeURIComponent(sheet)})

[2026-10-21_draft.xlsx](engram-artifact:${encodeURIComponent(sheet)})

Done.`
    const { text: body, files } = answerFiles(text)
    expect(files).toEqual([{ id: sheet, name: '2026-10-21_draft.xlsx' }])
    expect(body).toContain('[Get the sheet]')
    expect(body).not.toContain('[2026-10-21_draft.xlsx]')
    expect(answerFiles('No files here.')).toEqual({ text: 'No files here.', files: [] })
  })
})

it('opens the exact Accessibility settings link through the external window handler', () => {
  const html = answerHtml('[Settings](x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility)')
  expect(html).toContain('target="_blank"')
  expect(html).toContain('rel="noopener noreferrer"')
})

it('opens the Windows microphone settings link on any platform the answer is read on, and no other settings page', () => {
  expect(answerHtml('[마이크 설정](<ms-settings:privacy-microphone>)')).toContain('target="_blank"')
  expect(answerHtml('[카메라 설정](<ms-settings:privacy-webcam>)')).not.toContain('target="_blank"')
})

describe('qa143 one answer, one bubble, one card', () => {
  it('S14/S26 shows a lead line and its details as the blocks the model set apart, with code whole and no heading made of the lead', () => {
    const bubbles = answerBubbles('It is Gyeongbokgung.\n\nBuilt in 1395.\n\n```\na\n\nb\n```\n```replies\nMore\n```')
    expect(bubbles).toEqual(['It is Gyeongbokgung.\n\nBuilt in 1395.\n\n```\na\n\nb\n```'])
    expect(bubbles.map(bubble => answerHtml(bubble)).join('')).not.toMatch(/<h2|<hr/)
    expect(answerBubbles('Just one line.')).toEqual(['Just one line.'])
  })
  it('S04 cards a file once per turn, under the last answer that links it', () => {
    const link = (id: string) => `[${id}](engram-artifact:${encodeURIComponent(id)})`
    const messages = [
      { role: 'assistant', text: `Earlier turn.\n\n${link('deck.pptx')}` },
      { role: 'user', text: 'make it again' },
      { role: 'assistant', text: `Made it.\n\n${link('deck.pptx')}\n${link('notes.md')}` },
      { role: 'assistant', text: `Read it again.\n\n${link('deck.pptx')}` },
      { role: 'assistant', text: `Checked.\n\n\`\`\`replies\nOk\n\`\`\`\n\n${link('deck.pptx')}` },
    ]
    expect(laterFiles(messages)).toEqual(['', '', 'deck.pptx', 'deck.pptx', ''])
  })
})

describe('restatedAnswers (qa143 S32)', () => {
  const table = '| Item | Draft | Ours |\n| --- | --- | --- |\n| Price | 12,000 | |\n| Units | 300 | |\n| Margin | 18% | |'
  const answer = `Here are the draft numbers next to ours.\n\n${table}\n\nFill in the empty cells and I will redo the totals.`
  const said = (...texts: string[]) => [{ role: 'user', text: 'Use our numbers' }, ...texts.map(text => ({ role: 'assistant', text }))]

  it('hides an answer that its re-check says again as a second message', () => {
    const recheck = `I checked the ten draft values and found no mismatch.\n\nHere are the draft numbers next to ours.\n\n${table.replace('| --- | --- | --- |', '|---|---|---|')}\n\n**Fill in the empty cells and I will redo the totals.**\n\n\`\`\`replies\nOk\n\`\`\``
    expect(restatedAnswers(said(answer, recheck))).toEqual([false, true, false])
    expect(restatedAnswers(said('Here are the draft numbers next to ours.', recheck))).toEqual([false, true, false])
    expect(restatedAnswers(said(answer, answer, answer))).toEqual([false, true, true, false])
  })

  it('keeps a distinct later reply, a correction, another file, and another question', () => {
    expect(restatedAnswers(said(answer, 'Stopped here.'))).toEqual([false, false, false])
    expect(restatedAnswers(said('Reading the sheet first.', answer))).toEqual([false, false, false])
    expect(restatedAnswers(said('The total is 12.', 'Correction: the total is 15, not 12.'))).toEqual([false, false, false])
    const link = (name: string) => `[${name}](engram-artifact:${name})`
    expect(restatedAnswers(said(`${answer}\n\n${link('a.xlsx')}`, `${answer}\n\n${link('b.xlsx')}`))).toEqual([false, false, false])
    expect(restatedAnswers(said(`${answer}\n\n${link('a.xlsx')}`, `${answer}\n\n${link('a.xlsx')}`))).toEqual([false, true, false])
    expect(restatedAnswers([...said(answer), ...said(answer)])).toEqual([false, false, false, false])
    expect(restatedAnswers(said('', answer))).toEqual([false, false, false])
  })

  it('keeps an earlier answer whose sign or number a later one changed (r3 #1)', () => {
    expect(restatedAnswers(said('Balance: -12', 'Balance: 12'))).toEqual([false, false, false])
    expect(restatedAnswers(said('Ratio 1:2', 'Ratio 12'))).toEqual([false, false, false])
    expect(restatedAnswers(said('Sent 10 000', 'Sent 10000'))).toEqual([false, false, false])
    expect(restatedAnswers(said('| Price | 12 | |', '| Price | | 12 |'))).toEqual([false, false, false])
    expect(restatedAnswers(said('- Balance: **-12**', 'Balance: -12'))).toEqual([false, true, false])
  })

  it('keeps an earlier table when a later one corrects one row of it (r3 #2)', () => {
    const rows = Array.from({ length: 12 }, (_, i) => `| Item ${i} | ${i * 100} | ok |`).join('\n')
    const long = `Here are the numbers.\n\n| Item | Draft | Ours |\n| --- | --- | --- |\n${rows}\n| Margin | 18% | |`
    expect(restatedAnswers(said(long, long.replace('18%', '81%')))).toEqual([false, false, false])
    expect(restatedAnswers(said(long, long))).toEqual([false, true, false])
  })

  it('keeps the only check record of the turn (r3 #3)', () => {
    const turn = (first: boolean, second: boolean) => [{ role: 'user', text: 'Go' },
      { role: 'assistant', text: answer, ...(first ? { evidence: {} } : {}) }, { role: 'assistant', text: answer, ...(second ? { evidence: {} } : {}) }]
    expect(restatedAnswers(turn(true, false))).toEqual([false, false, false])
    expect(restatedAnswers(turn(true, true))).toEqual([false, true, false])
    expect(restatedAnswers(turn(false, true))).toEqual([false, true, false])
  })

  it('hides an answer said again with another label on the same file, not one for another file (r3 #4)', () => {
    const first = `${answer}\n\n[report.xlsx](engram-artifact:a.xlsx)`
    expect(restatedAnswers(said(first, `${answer}\n\n- [Open the report](engram-artifact:a.xlsx)`))).toEqual([false, true, false])
    expect(restatedAnswers(said(`Saved as [report](engram-artifact:a.xlsx).`, `Saved as [the file](engram-artifact:a.xlsx).`))).toEqual([false, true, false])
    expect(restatedAnswers(said(first, `${answer}\n\n[report.xlsx](engram-artifact:b.xlsx)`))).toEqual([false, false, false])
    expect(restatedAnswers(said(first, `${answer.replace('12,000', '21,000')}\n\n[Open the report](engram-artifact:a.xlsx)`))).toEqual([false, false, false])
  })
})

describe('an answer is drawn as one card and changes no character of what is shown', () => {
  const pinned: [string, { text: string; files?: { name: string; href: string }[] }, ThreadLang, number][] = [
    ['a loose list', { text: '창고 정리했어요.\n\n- 노 6개\n\n- 구명조끼 4개\n\n- 밧줄 2개' }, 'ko', 1],
    ['a table after an empty line', { text: 'Two ferries leave before noon.\n\n| Boat | Leaves |\n|---|---|\n| Gull | 07:40 |\n| Heron | 11:10 |' }, 'en', 1],
    ['four paragraphs', { text: 'The orchard opens at nine.\n\nPicking ends at four.\n\nBring your own basket.\n\nParking is free on weekdays.' }, 'en', 1],
    ['a block holding only a file card', { text: 'The seating plan is ready.', files: [{ name: 'seats.xlsx', href: '0a1b2c3d-1111-2222-3333-444455556666-seats.xlsx' }] }, 'en', 1],
    ['an answer ending in a replies block', { text: '견적은 공급처 확인이 올 때까지 보관해 둘게요.\n\n```replies\n지금 견적 보내줘\n공급처에 다시 물어봐\n```' }, 'ko', 1],
    ['a not-verified answer', { text: 'Not verified as complete.\n\nThe last batch stopped early.\n\nUnverified response:\nThe hall seats 120.\n\nThe stage is 8 metres wide.' }, 'en', 1],
    ['text split around a tool call', { text: '사진 폴더부터 볼게요.\n\n사진은 날짜별로 세 폴더에 나눠 뒀어요.\n\n가장 많은 건 3월이에요.' }, 'ko', 1],
  ]
  it.each(pinned)('%s', (_name, message, lang, count) => {
    const bubbles = drawnBubbles(message, lang)
    expect(bubbles).toHaveLength(count)
    expect(sameAsShown(bubbles, shown(message, lang))).toBe(true)
    expect(bubbles.join('\n')).not.toMatch(/```|replies/)
  })
  it('keeps the list, the table and every later paragraph whole inside a bubble', () => {
    expect(drawnBubbles(pinned[0]![1], 'ko')[0]).toContain('- 노 6개\n\n- 구명조끼 4개\n\n- 밧줄 2개')
    expect(drawnBubbles(pinned[1]![1], 'en')[0]).toMatch(/^Two ferries leave before noon\.\n\n\| Boat/)
    expect(drawnBubbles(pinned[2]![1], 'en')).toEqual(['The orchard opens at nine.\n\nPicking ends at four.\n\nBring your own basket.\n\nParking is free on weekdays.'])
    expect(answerFiles(drawnBubbles(pinned[3]![1], 'en')[0]!).files.map(file => file.name)).toEqual(['seats.xlsx'])
    expect(drawnBubbles(pinned[5]![1], 'en')).toEqual(['The hall seats 120.\n\nThe stage is 8 metres wide.'])
  })
  it('the identity check fails when a character is changed, dropped or a bubble is empty', () => {
    const message = pinned[2]![1], bubbles = drawnBubbles(message, 'en'), text = shown(message, 'en')
    expect(sameAsShown([bubbles[0]!.replace('nine', 'ten')], text)).toBe(false)
    expect(sameAsShown([bubbles[0]!.slice(0, -10)], text)).toBe(false)
    expect(sameAsShown([...bubbles, ''], text)).toBe(false)
  })
})
