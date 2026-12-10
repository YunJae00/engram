import { describe, expect, it } from 'vitest'
import { t } from '../src/renderer/src/i18n.js'
import { threadT } from '../src/renderer/src/lib/threadLang.js'
import { activityLabel, stepLabel } from '../src/renderer/src/lib/pendingStatus.js'

describe('activityLabel', () => {
  it('names the newest step, not the first one, and skips raw results', () => {
    expect(activityLabel(t, ['search_web: tide table', 'open_page: https://example.com'])).toBe(stepLabel(t, 'open_page: https://example.com'))
    expect(activityLabel(t, ['search_web: tide table', '  <- search_web: ten rows'])).toBe(stepLabel(t, 'search_web: tide table'))
  })
  it('is a fixed thinking word before any step', () => {
    expect(activityLabel(t, [])).toBe('Thinking')
    expect(activityLabel(threadT('ko'), [])).toBe('생각하는 중')
  })
  it('never shows a tool name or English in a Korean thread, whatever line arrives', () => {
    const ko = threadT('ko')
    for (const line of ['brand_new_tool: q3 numbers', 'Checking the current page to continue the routine', 'note: Comparing both quotes now', 'said: Pulling the totals together now'])
      expect(activityLabel(ko, [line]), line).toBe('일하는 중')
    expect(activityLabel(ko, ['said: 표로 묶는 중이에요.'])).toBe('표로 묶는 중이에요.')
  })
})

describe('activityLabel with the bot\'s newest sentence', () => {
  it('shows the sentence only until a step arrives, first line only, and never English in a Korean thread', () => {
    const ko = threadT('ko')
    expect(activityLabel(ko, [], '화분 물 주는 주기부터 볼게요.\n\n')).toBe('화분 물 주는 주기부터 볼게요.')
    expect(activityLabel(ko, ['search_web: 화분 물주기'], '화분 물 주는 주기부터 볼게요.')).toBe(activityLabel(ko, ['search_web: 화분 물주기']))
    expect(activityLabel(ko, [], 'Looking up the watering schedule now')).toBe('일하는 중')
    expect(activityLabel(ko, [], '  ')).toBe('생각하는 중')
  })
})

describe('stepLabel', () => {
  it('leaves free text alone and says a plain word for a tool it has no line for', () => {
    expect(stepLabel(t, '2/5: Sorting the receipts')).toBe('2/5: Sorting the receipts')
    expect(stepLabel(t, 'some_new_tool: arg')).toBe('Working')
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
})
