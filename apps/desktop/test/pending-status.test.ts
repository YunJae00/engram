import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { t } from '../src/renderer/src/i18n.js'
import { threadT } from '../src/renderer/src/lib/threadLang.js'
import { pendingStatus, stepLabel, workBlocks } from '../src/renderer/src/lib/pendingStatus.js'
import { BotWork } from '../src/renderer/src/components/BotWork.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: {} }))

const work = (lines: string[]) => renderToStaticMarkup(createElement(BotWork, { busy: true, lines }))

describe('pendingStatus', () => {
  it('keeps narration between grouped tools without dropping their detailed record', () => {
    const lines = ['search_web: options', 'open_page: https://example.com', 'said: I found two useful sources.', 'read_open_page: details', 'said: I will compare the results.']
    expect(workBlocks(lines)).toEqual([
      { type: 'tools', lines: lines.slice(0, 2) }, { type: 'said', text: 'I found two useful sources.' },
      { type: 'tools', lines: [lines[3]] }, { type: 'said', text: 'I will compare the results.' },
    ])
    const html = work(lines)
    expect(html).toContain('I found two useful sources.')
    expect(html).toContain('I will compare the results.')
    expect(html).not.toMatch(/search_web|open_page|read_open_page|example\.com|details/)
    for (const line of ['desktop_sequence: internal arguments', '← find_procedure: nothing has been saved', '  <- app_read: internal snapshot', 'some_new_tool: details']) expect(work([line])).toBe('')
  })
  it('is one fixed word for the whole wait and takes no step, so the waiting line cannot stream steps', () => {
    expect(pendingStatus(t)).toBe('Thinking')
    expect(pendingStatus(threadT('ko'))).toBe('생각하는 중')
    expect(pendingStatus.length).toBe(1)
  })
})

describe('stepLabel', () => {
  it('leaves lines it does not recognise alone', () => {
    expect(stepLabel(t, '  <- search_memory: nothing in the vault')).toBe('  <- search_memory: nothing in the vault')
    expect(stepLabel(t, 'some_new_tool: arg')).toBe('some_new_tool: arg')
  })
})

describe('plain words for the runtime and file tools', () => {
  it('names what is being done with a file, a pattern or a command', () => {
    expect(stepLabel(t, 'Read: C:/Users/me/Desktop/report.xlsx')).toBe('Reading report.xlsx')
    expect(stepLabel(t, String.raw`Read: C:\Users\me\Desktop\report.xlsx`)).toBe('Reading report.xlsx')
    expect(stepLabel(t, 'Glob: *agent*')).toBe('Looking for files (*agent*)')
    expect(stepLabel(t, 'Grep: total')).toBe('Searching files for “total”')
    expect(stepLabel(t, 'PowerShell: python make_xlsx.py')).toBe('Running a command (python make_xlsx.py)')
    expect(stepLabel(t, 'Write: C:/work/bot-1/parse.py')).toBe('Writing parse.py')
    expect(stepLabel(t, 'file_read: saved file')).toBe('Reading a saved file')
    expect(stepLabel(t, 'file_create_workbook: 부서별_매출_합계.xlsx')).toBe('Saving 부서별_매출_합계.xlsx')
    expect(stepLabel(t, 'note: Checking the result against your request')).toBe('Checking the result against your request')
    expect(stepLabel(t, 'report_result_check: ')).toBe('Reporting the check')
  })
  it('shows none of them in the chat; progress there is only what the bot said', () => {
    expect(work(['Glob: *agent*', 'Read: C:/x.md', 'Bash: python a.py', 'report_result_check: ', 'note: Checking the result against your request'])).toBe('')
  })
  it('keeps the step out of the waiting line', () => {
    expect((pendingStatus as (...args: unknown[]) => string)(t, 'Glob: *agent*')).toBe('Thinking')
  })
})
