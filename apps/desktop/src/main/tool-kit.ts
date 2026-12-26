import { botOfPlace } from '../shared/place.js'
import { activationRerank, addsWithWork, askPeerTool, botTools, connectorTools, deskSkills, engineCwd, friendTool, hybridMerge, LOOKUP_TOOLS, MEMBER_BLOCKED, skipWalls, peerRoster, PROFILE_TYPE, readFriends, recallFacts, roomTool, scheduleTool, teamTool, toRetrievedNote, type AgentTool, type BotToolDeps, type CardSaid, type ConnectorClient, type Engine, type FriendDesk, type Note, type NoteStore, type Picture, type Preferences, type ScheduleDeps, type SemanticHit, type Toast, type VaultPaths, type WebCourier } from 'core'
import { standingApprovalsTool } from './approval-tools.js'
import { workOnLane } from './agent-browser.js'
import { availableMemory } from './available-memory.js'
import { deskRunEnded } from './desk-ends.js'
import { useAppTool, vendorPlan, type DeskPlanner } from './desk-loop-tool.js'
import { desktopAgentTools, type DeskPort } from './desktop-agent.js'
import { desktopOptIn, type Consent } from './desktop-opt-in.js'
import { botFileTools, type FileHost, type ReadConsent } from './file-work.js'
import { isHelperLane } from './helper-lanes.js'
import { deskActivityTool, notificationsTool } from './host-tools.js'
import { learningTools } from './learning-wiring.js'
import { followUpSaid } from './midstream-followup.js'
import { personSounded, personSpoke } from './voice-onset.js'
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
  bot?: { schedule: ScheduleDeps; changed(created?: string[]): void; said(): string; kept?(added: number): void; picture?: Picture; here(): string; rooms(room: string): void }
  files?: { readable: string[]; workFolder: string; consent: ReadConsent; host: FileHost }
  office?: { outputs: OfficeOutputs; assertActive(): void }
  team?: { runner: Pick<ReturnType<typeof teamRunner>, 'tools' | 'askFriend' | 'askCard' | 'gone'>; kit: TurnKit; changed(): void }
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
    web: botTools({ ...inputs.web, batchReads: inputs.web?.batchReads !== false && channel.includes('~'), paths, courier: inputs.courier, retrieve: inputs.retrieve, facts: query => recallFacts(paths, botOfPlace(channel) ?? '', query), onMetric: metric => inputs.log('harness', JSON.stringify({ ...metric, channel })) }),
    team: bot ? [scheduleTool(bot.schedule), teamTool(paths, (created, removed) => { bot.changed(created); if (removed.length) void inputs.team?.runner.gone(removed).catch((error: unknown) => inputs.log('team', error)) }, bot.picture), roomTool(paths, bot.here, bot.rooms)] : [],
    learning: bot ? learningTools(paths, channel, bot.said, bot.kept) : [],
    files: files ? botFileTools(paths, channel, files.readable, [files.workFolder], files.consent, files.host) : [],
    office: office ? officeBuildTools(office.outputs, office.assertActive) : [],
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
  apps?: { desk: DeskPort; office: OfficePort; ask: NonNullable<Consent['ask']>; engine: Engine; plan?: DeskPlanner; readable?(): Promise<boolean>; step(line: string): void; language?: string }
  connectors?: { client: ConnectorClient; allowed(address: string): string | undefined; named(): string }
  friends?: { desk: FriendDesk; named(): string; card(what: { words: string; url: string }): Promise<CardSaid>; file?(name: string): Promise<{ text: string; attached: boolean } | undefined> }
  plan?: boolean
}

const PLAN_BLOCKED = /^(team$|use_app$|delete_file$|file_create|file_edit|render_file|excel_write|word_write|desktop_action|desktop_sequence|keep_)/

export function roleMenu(tools: AgentTool[], role: 'lead' | 'teammate', lookup = false): AgentTool[] {
  const chat = tools.filter(tool => tool.acts === false && !tool.buildOnly)
  if (role === 'lead') return chat
  return chat.filter(tool => !MEMBER_BLOCKED.test(tool.name) && (!lookup || LOOKUP_TOOLS.has(tool.name))).map(tool => tool.name === 'ask_person' ? skipWalls(tool) : tool)
}

export const chatMenu = (tools: AgentTool[]): AgentTool[] => roleMenu(tools, 'lead')

const onLane = (lane: string, tool: AgentTool): AgentTool => ({
  ...tool, run: (args, context) => workOnLane(lane, () => tool.run(args, context)),
  ...(tool.runRich ? { runRich: (args, context) => workOnLane(lane, () => tool.runRich!(args, context)) } : {}),
})

export function fullMenu(inputs: MenuInputs): AgentTool[] {
  const { channel, paths, host, apps, team, connectors, friends } = inputs
  const kit = toolKit(inputs)
  const bot = channel.startsWith('bot-')
  const appTools = apps ? desktopOptIn([...officeAgentTools(channel, kit.office, apps.office), ...desktopAgentTools(channel, apps.desk)], { ask: apps.ask }, apps.desk).map(tool => tool.name === 'permission_state' ? { ...tool, acts: false, effect: 'read' as const } : tool) : []
  return addsWithWork([...kit.web, ...inputs.evidence ?? [], ...inputs.attachments ?? [],
    ...kit.team, ...team ? team.runner.tools(channel, team.kit, team.changed) : [],
    deskActivityTool(host.activity),
    notificationsTool(host.notifications),
    { ...standingApprovalsTool(host.approvals), acts: false, effect: 'act' as const },
    ...bot && !isHelperLane(channel) ? [teammateSettingsTool(paths, botOfPlace(channel) ?? '', host.changed)] : [],
    ...bot && !channel.includes('~') ? [host.preferences.tool(host.confirm)] : [],
    ...connectors && bot && !isHelperLane(channel) ? connectorTools({ paths, ...connectors }) : [],
    ...friends && bot && !isHelperLane(channel) ? [friendTool({ paths, ...friends })] : [],
    ...friends && team && bot && !isHelperLane(channel) && !channel.includes('~') ? [askPeerTool({ paths, desk: friends.desk, card: friends.card, named: async () => `${friends.named()}\n${await team.runner.askCard(channel)}`, open: (friend, bot, question, reachable) => team.runner.askFriend(channel, team.kit, friend, bot, question, reachable) })] : [],
    ...kit.learning,
    ...kit.files, ...appTools,
    ...apps ? [useAppTool({ channel, tools: appTools, engine: apps.engine, available: apps.desk.available, plan: apps.plan ?? vendorPlan(apps.engine, engineCwd(paths)), workdir: engineCwd(paths), observation: apps.desk.quietSnapshot, windows: apps.desk.desktopWindows, ...apps.readable ? { readable: apps.readable } : {}, ...apps.language ? { language: apps.language } : {}, said: signal => personSpoke(channel, signal), sound: signal => personSounded(channel, signal), step: apps.step, skills: deskSkills(paths), ended: result => deskRunEnded(channel, result, signal => followUpSaid(channel, signal)) })] : []], () => inputs.bot?.said() ?? '').filter(tool => !inputs.plan || !PLAN_BLOCKED.test(tool.name)).map(tool => onLane(channel, tool))
}

export const reachable = async (paths: VaultPaths, tools: AgentTool[]): Promise<AgentTool[]> => !tools.some(tool => tool.name === 'ask_peer') || peerRoster((await readFriends(paths)).friends, []).length ? tools : tools.filter(tool => tool.name !== 'ask_peer')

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
