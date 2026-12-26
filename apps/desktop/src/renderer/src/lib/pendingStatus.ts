import type { StringKey, Translate } from '../i18n.js'
import { readsKorean } from '../../../shared/reads-korean.js'
import { WORK_KO } from './threadLangKo.js'
import { isStep } from '../../../shared/bot-state.js'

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
  Glob: 'Looking for files', Grep: 'Searching inside files', LS: 'Listing a folder',
  Write: arg => `Writing ${fileName(arg)}`, Edit: arg => `Editing ${fileName(arg)}`, MultiEdit: arg => `Editing ${fileName(arg)}`, NotebookEdit: arg => `Editing ${fileName(arg)}`,
  Bash: 'Running a command', PowerShell: 'Running a command', Shell: 'Running a command',
  file_read: arg => `Reading ${fileName(arg)}`, file_read_workbook: arg => `Reading the workbook ${fileName(arg)}`, file_read_package: arg => `Reading the document ${fileName(arg)}`,
  render_file: 'Rendering a file', file_create_copy: arg => `Saving ${fileName(arg)}`, file_create_workbook: arg => `Saving ${fileName(arg)}`, file_edit_package: arg => `Updating ${fileName(arg)}`,
  find_files: arg => `Finding files named like “${arg}”`, file_move: 'Moving files', delete_file: 'Asking before deleting a file', open_skill: 'Reading a how-to it was shown',
  outage: 'No answer came back; sending again shortly',
  task_plan: 'Planning the steps', report_result_check: 'Reporting the check', collect_results: 'Checking collected details',
  artifact_read: arg => `Reading ${fileName(arg)}`,
  search_chats: 'Looking back over earlier chats', keep_in_mind: 'Writing something down', keep_how_to: 'Writing down how it is done', desk_activity: 'Looking at what was done today', notifications: 'Checking notifications',
  assign: 'Handing out the parts', standing_approvals: 'Checking what is allowed', list_windows: 'Looking at the open windows', list_apps: 'Looking at the apps', look_desktop: 'Looking at the screen', read_desktop: 'Reading the screen', desktop_action: 'Working in an app', desktop_sequence: 'Working in an app',
  read_live_document: 'Reading the open document', edit_live_document: 'Editing the open document', compose_live_document: 'Writing in the open document', verify: 'Checking the result', capture_evidence: 'Keeping a picture of the screen', wait_for: 'Waiting', upload_file: 'Uploading a file',
  desk_open: arg => `Opening ${arg}`, desk_set: arg => `Typing in ${arg}`, desk_press: arg => `Pressing in ${arg}`, desk_key: arg => `Pressing a key in ${arg}`, desk_scroll: arg => `Scrolling in ${arg}`, desk_find: arg => `Reading ${arg}`, desk_wait: arg => `Reading ${arg}`,
  app_read: 'Reading the app', app_text: 'Reading text in the app', app_set: 'Typing into the app', app_press: 'Pressing in the app', open_app: 'Opening an app', page_steps: 'Pressing and typing on the page', read_pages: 'Reading a few pages',
  ask_teammate: 'Asking the team', ask_peer: "Asking a friend's bot", ask_owner: 'Asking its owner', hand_back: 'Handing back what it found', build: 'Getting ready to make the file', connect: 'Connecting', use_connector: 'Using a connected app', find_skills: 'Looking for a how-to', friend: 'Sorting out friends', page_each: 'Looking through several pages', permission_state: 'Checking permissions', preferences: 'Sorting out settings', read_attachment: 'Reading the file you sent', room: 'Sorting out the room', steer: 'Changing the work', stop: 'Stopping', system_volume: 'Changing the volume', team: 'Sorting out the team', teammate_settings: 'Changing a teammate setting', work_calculate: 'Working it out',
}
const BARE: Record<string, StringKey> = { search_web: 'bots.stepSearch' }
const BLANK = '\uE000', BLANK_NOTE = /\s*\(\s*\uE000\s*\)/g
const NAMED_PAGE: Record<string, StringKey> = { open_page: 'bots.stepOpenNamedPage', read_open_page: 'bots.stepReadNamedPage' }
const pageName = (arg: string): string => (/^https?:\/\/([^/?#]+)/i.exec(arg)?.[1] ?? arg).replace(/^www\./i, '')
const SPOKEN = /^(note|verification|switch|aside|resume): /
const fileName = (arg: string): string => {
  if (arg.trim() === 'saved file') return 'a saved file'
  return arg.trim().split(/[\\/]/).pop() || 'a file'
}

export function stepLabel(t: Translate, line: string, page = ''): string {
  const match = /^([A-Za-z_]+): ([^]*)$/.exec(line)
  if (!match) return line
  const work = ((t as { lang?: string }).lang === 'ko' && WORK_KO[match[1]!]) || WORK[match[1]!]
  if (work) return typeof work === 'string' ? work : match[2]!.trim() ? work(match[2]!) : t('bots.working')
  const named = NAMED_PAGE[match[1]!] && pageName((match[1] === 'read_open_page' && page) || match[2]!.trim())
  if (named) return t(NAMED_PAGE[match[1]!]!, { arg: named })
  const key = STEP_LABEL[match[1]!]
  if (key) {
    const arg = match[2]!.trim()
    if (arg) return t(key, { arg })
    const text = t(key, { arg: BLANK }).replace(BLANK_NOTE, '')
    return text.includes(BLANK) ? t(BARE[match[1]!] ?? 'bots.working') : text
  }
  if (SPOKEN.test(line)) return match[2]!.trim() || t('bots.working')
  return t('bots.working')
}

export function activityLabel(t: Translate, lines: readonly string[], awaiting = false, name = ''): string {
  const line = lines.filter(isStep).at(-1)
  const page = lines.filter(one => one.startsWith('open_page: ')).at(-1)?.slice('open_page: '.length).trim()
  if (line === undefined || awaiting) return name ? t('bots.typing', { name }) : t('bots.thinking')
  const label = stepLabel(t, line, page)
  return (t as { lang?: string }).lang === 'ko' && !readsKorean(label) ? t('bots.working') : label
}
