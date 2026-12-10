import type { StringKey, Translate } from '../i18n.js'
import { readsKorean } from '../../../shared/reads-korean.js'
import { WORK_KO } from './threadLangKo.js'

const STEP_LABEL: Record<string, StringKey> = {
  find_procedure: 'bots.stepFindProcedure',
  search_memory: 'bots.stepSearchMemory',
  read_note: 'bots.stepReadNote',
  search_web: 'bots.stepSearchWeb',
  open_page: 'bots.stepOpenPage',
  read_open_page: 'bots.stepReadPage',
  propose_note: 'bots.stepWriteDown',
  propose_edit: 'bots.stepWriteDown',
  propose_file: 'bots.stepWriteDown',
  ask_person: 'bots.stepAsk',
  run_procedure: 'bots.stepRun',
  press: 'bots.stepPress',
  type_text: 'bots.stepType',
  choose: 'bots.stepChoose',
  scroll: 'bots.stepScroll',
  hover: 'bots.stepHover',
  press_key: 'bots.stepKey',
  press_point: 'bots.stepPressPoint',
  reveal: 'bots.stepReveal',
  look: 'bots.stepLook',
  aside: 'bots.stepAside',
  resume: 'bots.stepResume',
}

const WORK: Record<string, string | ((arg: string) => string)> = {
  ppt_build: 'Creating a presentation in PowerPoint', ppt_read: 'Checking the presentation', ppt_edit: 'Updating the open presentation',
  word_write: 'Creating a document in Word', word_read: 'Checking the document', word_edit: 'Updating the open document',
  excel_write: 'Updating the workbook in Excel', excel_read: 'Checking the workbook', excel_workbooks: 'Finding the workbook',
  outlook_mail: 'Looking through your mail', outlook_read: 'Reading a mail', outlook_draft: 'Drafting a mail', outlook_calendar: 'Checking your calendar', schedule: 'Keeping it for later',
  Read: arg => `Reading ${fileName(arg)}`, NotebookRead: arg => `Reading ${fileName(arg)}`,
  Glob: arg => `Looking for files (${arg})`, Grep: arg => `Searching files for “${arg}”`, LS: 'Listing a folder',
  Write: arg => `Writing ${fileName(arg)}`, Edit: arg => `Editing ${fileName(arg)}`, MultiEdit: arg => `Editing ${fileName(arg)}`, NotebookEdit: arg => `Editing ${fileName(arg)}`,
  Bash: arg => `Running a command (${arg.slice(0, 60)})`, PowerShell: arg => `Running a command (${arg.slice(0, 60)})`, Shell: arg => `Running a command (${arg.slice(0, 60)})`,
  file_read: arg => `Reading ${fileName(arg)}`, file_read_workbook: arg => `Reading the workbook ${fileName(arg)}`, file_read_package: arg => `Reading the document ${fileName(arg)}`,
  render_file: 'Rendering a file', file_create_copy: arg => `Saving ${fileName(arg)}`, file_create_workbook: arg => `Saving ${fileName(arg)}`, file_edit_package: arg => `Updating ${fileName(arg)}`,
  find_files: arg => `Finding files named like “${arg}”`, file_move: 'Moving files', open_skill: 'Reading a how-to it was shown',
  outage: arg => `${arg} is not answering on its side; sending again shortly`,
  task_plan: 'Planning the steps', report_result_check: 'Reporting the check', collect_results: 'Checking collected details',
  artifact_read: arg => `Reading ${fileName(arg)}`,
}
const NAMED_PAGE: Record<string, StringKey> = { open_page: 'bots.stepOpenNamedPage', read_open_page: 'bots.stepReadNamedPage' }
const pageName = (arg: string): string => (/^https?:\/\/([^/?#]+)/i.exec(arg)?.[1] ?? arg).replace(/^www\./i, '')
const SPOKEN = /^(note|verification|switch|aside|resume): /
const fileName = (arg: string): string => {
  if (arg.trim() === 'saved file') return 'a saved file'
  return arg.trim().split(/[\\/]/).pop() || 'a file'
}

export function stepLabel(t: Translate, line: string, page = ''): string {
  if (line.startsWith(SAID)) return line.slice(SAID.length)
  const match = /^([A-Za-z_]+): ([^]*)$/.exec(line)
  if (!match) return line
  const work = ((t as { lang?: string }).lang === 'ko' && WORK_KO[match[1]!]) || WORK[match[1]!]
  if (work) return typeof work === 'function' ? work(match[2]!) : work
  const named = NAMED_PAGE[match[1]!] && pageName((match[1] === 'read_open_page' && page) || match[2]!.trim())
  if (named) return t(NAMED_PAGE[match[1]!]!, { arg: named })
  const key = STEP_LABEL[match[1]!]
  if (key) {
    const arg = match[2]!.trim()
    const text = t(key, { arg })
    return arg ? text : text.replace(/\s*\(\s*\)/g, '')
  }
  if (SPOKEN.test(line)) return match[2]!.trim() || line
  return t('bots.working')
}

const SAID = 'said: '
export function activityLabel(t: Translate, lines: readonly string[], said = ''): string {
  const line = lines.filter(one => !/^\s*<- /.test(one)).at(-1)
  const page = lines.filter(one => one.startsWith('open_page: ')).at(-1)?.slice('open_page: '.length).trim()
  const label = line === undefined ? said.trim().split('\n')[0]!.trim() || t('bots.thinking') : stepLabel(t, line, page)
  return (t as { lang?: string }).lang === 'ko' && !readsKorean(label) ? t('bots.working') : label
}
