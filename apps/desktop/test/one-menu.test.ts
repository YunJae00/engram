import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { openWorld, worldTools } from '../src/main/answer.js'
import { teamRunner } from '../src/main/team-runner.js'
import { appWorld, recorder, scratchRoot } from './app-jobs.js'
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))

const size = (tools: { description: string; argsSchema: object }[]) => tools.reduce((sum, one) => sum + one.description.length + JSON.stringify(one.argsSchema).length, 0)
const APP = ['search_memory', 'read_note', 'find_procedure', 'open_skill', 'propose_note', 'propose_edit', 'find_skills', 'read_pages', 'open_page', 'search_web', 'read_open_page', 'press', 'type_text', 'choose', 'scroll', 'hover', 'press_key', 'reveal', 'press_point', 'page_steps', 'page_each', 'look', 'ask_person', 'run_procedure', 'wait_for', 'verify', 'capture_evidence', 'upload_file', 'schedule', 'team', 'assign', 'steer', 'stop', 'desk_activity', 'notifications', 'standing_approvals', 'teammate_settings', 'preferences', 'keep_in_mind', 'keep_how_to', 'search_chats', 'work_calculate', 'file_read', 'file_create_copy', 'file_read_workbook', 'file_read_package', 'file_edit_package', 'find_files', 'file_create_workbook', 'file_move', 'render_file', 'excel_workbooks', 'excel_read', 'excel_write', 'outlook_mail', 'outlook_read', 'outlook_draft', 'outlook_calendar', 'word_write', 'ppt_build', 'ppt_read', 'ppt_edit', 'word_read', 'word_edit', 'app_read', 'app_set', 'app_press', 'app_text', 'list_apps', 'open_app', 'list_windows', 'read_desktop', 'look_desktop', 'desktop_action', 'desktop_sequence', 'read_live_document', 'edit_live_document', 'compose_live_document', 'system_volume', 'permission_state']
const RUNNER = ['search_memory', 'read_note', 'find_procedure', 'open_skill', 'propose_note', 'propose_edit', 'find_skills', 'read_pages', 'open_page', 'search_web', 'read_open_page', 'ask_person', 'work_calculate', 'file_read', 'file_create_copy', 'file_read_workbook', 'file_read_package', 'file_edit_package', 'find_files', 'file_create_workbook', 'file_move', 'schedule', 'team', 'keep_in_mind', 'keep_how_to', 'search_chats', 'assign', 'steer', 'stop']

it('measures the app menu and the runner menu as they are built today', async () => {
  const root = await scratchRoot('one-menu')
  const app = await appWorld('claude', root)
  const appMenu = await app.toolSet({ channel: app.channel, native: undefined, computerUse: true, attachments: { context: '', paths: [], evidencePaths: [], tools: [] }, primary: true })
  const world = await openWorld(join(root, 'runner'), recorder('claude', []))
  world.team = teamRunner({ paths: world.paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, stop: async () => undefined, busy: () => false })
  const runnerMenu = worldTools(world, '가마일지 정리해줘')
  expect({ names: appMenu.map(one => one.name), size: size(appMenu) }).toEqual({ names: APP, size: 45271 })
  expect({ names: runnerMenu.map(one => one.name), size: size(runnerMenu) }).toEqual({ names: RUNNER, size: 14748 })
}, 60_000)
