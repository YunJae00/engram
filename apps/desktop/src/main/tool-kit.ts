import { activationRerank, askPeerTool, botTools, connectorTools, friendTool, hybridMerge, PROFILE_TYPE, recallFacts, scheduleTool, teamTool, toRetrievedNote, type AgentTool, type BotToolDeps, type CardSaid, type ConnectorClient, type FriendDesk, type Note, type NoteStore, type Preferences, type ScheduleDeps, type SemanticHit, type Toast, type VaultPaths, type WebCourier } from 'core'
import { standingApprovalsTool } from './approval-tools.js'
import { availableMemory } from './available-memory.js'
import { desktopAgentTools, type DeskPort } from './desktop-agent.js'
import { desktopOptIn, type Consent } from './desktop-opt-in.js'
import { botFileTools, type FileHost, type ReadConsent } from './file-work.js'
import { isHelperLane } from './helper-lanes.js'
import { deskActivityTool, notificationsTool } from './host-tools.js'
import { learningTools } from './learning-wiring.js'
import { ROOM_FOR_EMBEDDER } from './memory-plan.js'
import { officeBuildTools, type OfficeOutputs } from './office-agent.js'
import { officeAgentTools, type OfficePort } from './office-live.js'
import type { TurnKit, teamRunner } from './team-runner.js'
import { teammateSettingsTool } from './teammate-tools.js'

export interface ToolKitInputs {
  paths: VaultPaths
  channel: string
  courier: WebCourier | null
  retrieve: BotToolDeps['retrieve']
  log(tag: string, detail: unknown): void
  web?: Omit<BotToolDeps, 'paths' | 'courier' | 'retrieve' | 'facts' | 'onMetric'>
  bot?: { schedule: ScheduleDeps; changed(created?: string[]): void; said(): string; kept?(added: number): void }
  files?: { readable: string[]; workFolder: string; consent: ReadConsent; host: FileHost }
  office?: { outputs: OfficeOutputs; personal: string; assertActive(): void }
}

export interface ToolKit {
  web: AgentTool[]
  team: AgentTool[]
  learning: AgentTool[]
  files: AgentTool[]
  office: AgentTool[]
}

export function toolKit(inputs: ToolKitInputs): ToolKit {
  const { paths, channel, bot, files, office } = inputs
  return {
    web: botTools({ ...inputs.web, paths, courier: inputs.courier, retrieve: inputs.retrieve, facts: query => recallFacts(paths, channel.startsWith('bot-') ? channel.slice('bot-'.length) : '', query), onMetric: metric => inputs.log('harness', JSON.stringify({ ...metric, channel })) }),
    team: bot ? [scheduleTool(bot.schedule), teamTool(paths, bot.changed)] : [],
    learning: bot ? learningTools(paths, channel, bot.said, bot.kept) : [],
    files: files ? botFileTools(paths, channel, files.readable, [files.workFolder], files.consent, files.host) : [],
    office: office ? officeBuildTools(office.outputs, office.personal, office.assertActive) : [],
  }
}

export interface MenuInputs extends ToolKitInputs {
  host: {
    activity(days: number): Promise<string | null>
    notifications(app: string, days: number): Promise<Toast[]>
    approvals: Parameters<typeof standingApprovalsTool>[0]
    preferences: Preferences
    confirm(words: string): Promise<boolean>
    changed(): void
  }
  evidence?: AgentTool[]
  attachments?: AgentTool[]
  team?: { runner: Pick<ReturnType<typeof teamRunner>, 'tools' | 'askFriend' | 'askCard'>; kit: TurnKit; changed(): void }
  apps?: { desk: DeskPort; office: OfficePort; consent: Consent }
  connectors?: { client: ConnectorClient; allowed(address: string): string | undefined; named(): string }
  friends?: { desk: FriendDesk; named(): string; card(what: { words: string; url: string }): Promise<CardSaid> }
  plan?: boolean
}

const PLAN_BLOCKED = /^(team$|file_create|file_edit|render_file|excel_write|word_write|desktop_action|desktop_sequence|keep_)/

export type Menu = 'chat' | 'build'

export const TOOL_MENU: Readonly<Record<string, Menu>> = {
  read_attachment: 'chat', search_memory: 'chat', read_note: 'chat', propose_note: 'chat', propose_edit: 'chat', read_pages: 'chat', open_page: 'chat',
  search_web: 'chat', read_open_page: 'chat', look: 'chat', scroll: 'chat', reveal: 'chat', ask_person: 'chat', schedule: 'chat', team: 'chat', assign: 'chat',
  steer: 'chat', stop: 'chat', desk_activity: 'chat', notifications: 'chat', standing_approvals: 'chat', teammate_settings: 'chat', preferences: 'chat',
  connect: 'chat', use_connector: 'chat', friend: 'chat', ask_peer: 'chat', keep_in_mind: 'chat', search_chats: 'chat', work_calculate: 'chat',
  file_read: 'chat', file_read_workbook: 'chat', file_read_package: 'chat', find_files: 'chat', file_move: 'chat', find_procedure: 'chat',
  run_procedure: 'chat', press: 'chat', type_text: 'chat', choose: 'chat', hover: 'chat', press_key: 'chat', press_point: 'chat', page_steps: 'chat',
  page_each: 'chat', wait_for: 'chat', verify: 'chat', capture_evidence: 'chat', upload_file: 'chat',
  app_press: 'build', open_skill: 'build', find_skills: 'build', keep_how_to: 'build', file_create_copy: 'build', file_edit_package: 'build',
  file_create_workbook: 'build', render_file: 'build', excel_workbooks: 'build', excel_read: 'build', excel_write: 'build', outlook_mail: 'build',
  outlook_read: 'build', outlook_draft: 'build', outlook_calendar: 'build', word_write: 'build', word_read: 'build', word_edit: 'build', ppt_build: 'build',
  ppt_read: 'build', ppt_edit: 'build', app_read: 'build', app_set: 'build', app_text: 'build', list_apps: 'build', open_app: 'build', list_windows: 'build',
  read_desktop: 'build', look_desktop: 'build', desktop_action: 'build', desktop_sequence: 'build', system_volume: 'build', permission_state: 'build',
  read_live_document: 'build', edit_live_document: 'build', compose_live_document: 'build',
}

export const chatMenu = (tools: AgentTool[]): AgentTool[] => tools.filter(tool => TOOL_MENU[tool.name] === 'chat')

export function fullMenu(inputs: MenuInputs): AgentTool[] {
  const { channel, paths, host, apps, team, connectors, friends } = inputs
  const kit = toolKit(inputs)
  const bot = channel.startsWith('bot-')
  const appTools = apps ? desktopOptIn([...officeAgentTools(channel, kit.office, apps.office), ...desktopAgentTools(channel, apps.desk)], apps.consent, apps.desk) : []
  return [...kit.web, ...inputs.evidence ?? [], ...inputs.attachments ?? [],
    ...kit.team, ...team ? team.runner.tools(channel, team.kit, team.changed) : [],
    deskActivityTool(host.activity),
    notificationsTool(host.notifications),
    standingApprovalsTool(host.approvals),
    ...bot && !isHelperLane(channel) ? [teammateSettingsTool(paths, channel.slice('bot-'.length), host.changed)] : [],
    ...bot && !channel.includes('~') ? [host.preferences.tool(host.confirm)] : [],
    ...connectors && bot && !isHelperLane(channel) ? connectorTools({ paths, ...connectors }) : [],
    ...friends && bot && !isHelperLane(channel) ? [friendTool({ paths, ...friends })] : [],
    ...friends && team && bot && !isHelperLane(channel) && !channel.includes('~') ? [askPeerTool({ paths, desk: friends.desk, card: friends.card, named: async () => `${friends.named()}\n${await team.runner.askCard(channel)}`, open: (friend, question, reachable) => team.runner.askFriend(channel, team.kit, friend, question, reachable) })] : [],
    ...kit.learning,
    ...kit.files, ...appTools].filter(tool => !inputs.plan || !PLAN_BLOCKED.test(tool.name))
}

export type MeaningSearch = (query: string, limit: number) => Promise<SemanticHit[]>

export function noteSearch(store: NoteStore, meaning: { full: MeaningSearch; live: MeaningSearch }, log: (tag: string, detail: unknown) => void): BotToolDeps['retrieve'] {
  return async (query, limit) => {
    const semantic =
      availableMemory() > ROOM_FOR_EMBEDDER
        ? await meaning.full(query, limit)
        : await meaning.live(query, limit)
    const closeness = new Map(semantic.map((one) => [one.id, one.score]))
    log(
      'bot-retrieve',
      `"${query.slice(0, 40)}" free=${(availableMemory() / 1e9).toFixed(1)}GB byMeaning=${semantic.length}${semantic[0] ? ` top=${semantic[0].score.toFixed(2)}` : ''}`,
    )
    const hits = activationRerank(
      hybridMerge(store.search(query), semantic, limit),
      (id) => store.get(id),
    )
    return hits
      .map((h) => store.get(h.id))
      .filter((n): n is Note => n !== null && n.front.status === 'current' && n.front.type !== 'routine' && n.front.type !== PROFILE_TYPE)
      .slice(0, limit)
      .map((note) => ({ ...toRetrievedNote(note), meaning: closeness.get(note.front.id) ?? 0 }))
  }
}
