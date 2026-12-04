import type { CharacterId } from '../../../../packages/core/src/bot-character.js'
import type { McpInfoDto, McpConnectResultDto, McpClientDto, NoteDto, CardDto, CardDetailDto, InboxDto, BotDto, BotTurnDto, RoutineBlockDto, UpdateCheckDto, EngineStatusDto, DelegatedTaskDto, ChatRequestDto, ChatAttachmentDto, ChatAttachmentPreviewDto, SweepReportDto, SearchHitDto, MetaPatch, ApproveOptionsDto, SyncStatusDto, BrainFabricDto, AbsorbStatusDto, PendingWorkDto, EngramEvent, AgentInputDto, NativeSurfaceDto, DiagnosticsDto } from './types.js'
import type { DesktopApi } from './desktop.js'
import type { DevelopersApi } from './developers.js'
import type { SidebarLayout } from 'core'
import type { SidebarChange } from 'core'
import type { SidebarKind } from 'core'

export interface EngramApi extends DesktopApi, DevelopersApi {
  artifactReveal(id: string): Promise<void>
  artifactOpen(id: string): Promise<void>
  artifactRead(id: string): Promise<ArtifactViewDto>
  nativeEnabled(): Promise<boolean>
  nativeFocusShell(): void
  nativeLayout(surfaces: NativeSurfaceDto[]): Promise<void>
  nativeSnapshot(lane: string): Promise<string | null>
  agentWatch(on: boolean): Promise<{ on: boolean; url?: string }>
  agentInput(input: AgentInputDto, lane: string): Promise<void>
  agentGo(url: string, lane?: string): Promise<void>
  agentRefresh(): Promise<void>
  agentHistory(lane: string): Promise<{ back: boolean; forward: boolean }>
  agentNavigate(lane: string, direction: 'back' | 'forward' | 'reload'): Promise<void>
  agentResize(lane: string, width: number, height: number): Promise<void>
  agentLane(lane: string): Promise<{ on: boolean; url?: string }>
  chatFresh(botId: string): Promise<void>
  modelsList(id?: 'claude' | 'codex', profile?: string): Promise<ModelChoiceDto[]>
  aiCheck(): Promise<void>
  agentState(): Promise<{ on: boolean; url?: string; lane?: string }>
  listNotes(): Promise<NoteDto[]>
  readNote(id: string): Promise<{ note: NoteDto; body: string }>
  saveNoteBody(id: string, body: string): Promise<void>
  updateMeta(id: string, patch: MetaPatch): Promise<NoteDto>
  verifyNote(id: string): Promise<NoteDto>
  unlinkNote(fromId: string, toId: string): Promise<NoteDto>
  lineageChain(id: string): Promise<NoteDto[]>
  readNoteBody(id: string): Promise<string>
  listCards(): Promise<CardDto[]>
  cardDetail(id: string): Promise<CardDetailDto>
  approveCard(id: string, options: ApproveOptionsDto): Promise<void>
  rejectCard(id: string, reason: string): Promise<void>
  inboxList(): Promise<InboxDto>
  inboxRetry(): Promise<SweepReportDto>
  sweep(): Promise<SweepReportDto>
  brainFabric(): Promise<BrainFabricDto>
  chatAbort(channel?: string, said?: string): Promise<void>
  chatActive(): Promise<string[]>
  studyList(botId: string): Promise<StudyDto[]>
  studyAnswer(id: string, answer: 'go' | 'later' | 'keep' | 'wrong'): Promise<{ ask?: string }>
  chatSay(channel: string, text: string): Promise<{ ok: boolean; reply?: string; action?: 'stop' }>
  chatQueued(botId: string, pending: boolean): Promise<void>
  errandStart(goal: string, botId?: string): Promise<{ ok: boolean; error?: string }>
  botsList(): Promise<BotDto[]>
  siteIcon(origin: string, shortcut?: boolean): Promise<string | null>
  sidebarLayout(kind?: SidebarKind): Promise<SidebarLayout>
  sidebarChange(request: SidebarChange): Promise<SidebarLayout>
  botCreate(input: { name: string; purpose?: string; character?: CharacterId }): Promise<BotDto>
  botTranscript(id: string): Promise<BotTurnDto[]>
  botTranscriptPage(id: string, before: number, limit?: number): Promise<BotTurnDto[]>
  botUpdate(id: string, patch: Partial<Pick<BotDto, 'name' | 'purpose' | 'avatar' | 'label' | 'hidden' | 'notify' | 'skills' | 'templateId'>> & { primary?: boolean }): Promise<BotDto>
  botCreateFromTemplate(templateId: string, options?: { name?: string }): Promise<BotDto>
  errandWallDone(verdict: 'resolved' | 'skip'): Promise<void>
  tasksList(): Promise<DelegatedTaskDto[]>
  firstSetupStatus(): Promise<FirstSetupDto>
  firstSetupSkip(): Promise<void>
  habitsList(): Promise<HabitDraftDto[]>
  habitsAnswer(key: string, keep: boolean): Promise<HabitDraftDto[]>
  taskDecide(id: string, approvalId: string, answer: 'approve' | 'approve-task' | 'decline'): Promise<void>
  routineRun(
    id: string,
    force?: boolean,
    slots?: Record<string, string>,
  ): Promise<{ ok: boolean; error?: string; blocked?: RoutineBlockDto; botId?: string }>
  routineWallDone(routineId: string, verdict: 'resolved' | 'skip'): Promise<void>
  routineSubmitDone(routineId: string, verdict: 'approve' | 'always' | 'cancel'): Promise<void>
  pressAskDone(channel: string, verdict: 'approve' | 'always' | 'cancel'): Promise<void>
  search(query: string, strict?: boolean): Promise<SearchHitDto[]>
  engines(): Promise<EngineStatusDto[]>
  enginesRefresh(): Promise<EngineStatusDto[]>
  engineConnect(id: 'claude' | 'codex', profile?: string): Promise<{ ok: boolean; message?: string }>
  installClaude(): Promise<void>
  claudeInstallHelp(): Promise<void>
  engineLogins(): Promise<EngineLoginDto[]>
  engineCancelLogin(id: 'claude' | 'codex', profile?: string): Promise<void>
  engineOpenLogin(id: 'claude' | 'codex', profile?: string): Promise<void>
  engineDisconnect(id: 'claude' | 'codex'): Promise<void>
    engineStates(ids?: ('claude' | 'codex')[]): Promise<EngineStatusDto[]>
    brainConnectionGet(provider: BrainConnectionProvider): Promise<BrainConnectionDto | null>
    brainConnectionSet(provider: BrainConnectionProvider, input: BrainConnectionInput): Promise<BrainConnectionDto>
    brainConnectionClear(provider: BrainConnectionProvider): Promise<void>
    accountProfiles(): Promise<import('./account-profiles.js').AccountProfiles>
    accountProfileStates(): Promise<import('./account-profiles.js').AccountProfileState[]>
    accountProfileAdd(provider: 'claude' | 'codex', name: string): Promise<import('./account-profiles.js').AccountProfiles>
    accountProfileUse(provider: 'claude' | 'codex', id: string): Promise<void>
  onEvent(listener: (event: EngramEvent) => void): () => void
  hideQuickCapture(): void
  quickComet(message: string, attachments?: string[]): Promise<string>
  quickLayout(height: number): Promise<void>
  quickOpenApp(): Promise<void>
  quickPickFiles(count: number): Promise<ChatAttachmentDto[]>
  resetApp(): Promise<boolean>
  showQuickComet(): Promise<void>
  readonly developerUiEnabled: boolean
  pathForFile(file: File): string
  chatSend(request: ChatRequestDto): Promise<void>
  chatAttach(name: string, data: Uint8Array): Promise<ChatAttachmentDto>
  chatAttachmentPreview(id: string): Promise<ChatAttachmentPreviewDto>
  chatAttachmentCopy(id: string): Promise<void>
  copyText(text: string): Promise<void>
  activityGet(): Promise<boolean>
  activitySet(enabled: boolean): Promise<boolean>
  sessionWatchGet(): Promise<boolean>
  sessionWatchSet(enabled: boolean): Promise<boolean>
  reportLongTask(ms: number): void
  syncStatus(): Promise<SyncStatusDto>
  syncNow(): Promise<SyncStatusDto>
  syncBrief(): Promise<string>
  importPick(): Promise<string | null>
  absorbStatus(): Promise<AbsorbStatusDto>
  librarianPending(): Promise<PendingWorkDto>
  onboardDefaults(): Promise<{ defaultRoot: string }>
  onboardComplete(payload: OnboardPayload): Promise<void>
  enginesDetected(): Promise<boolean>
  appVersion(): Promise<string>
  vaultReady(): Promise<boolean>
  revealVaultRoot(root: string): Promise<void>
  relaunch(): Promise<void>
  updateInstall(): Promise<{ started: boolean; reason?: string }>
  updateCheck(): Promise<UpdateCheckDto>
  updateState(): Promise<UpdateCheckDto>
  settingsGet(): Promise<AppSettingsDto>
  settingsSet(settings: Partial<AppSettingsDto>): Promise<void>
  aiSelectionSet(scope: string, selection: { engine: 'claude' | 'codex'; model: string; effort?: import('core').ReasoningEffort }): Promise<void>
  mcpInfo(): Promise<McpInfoDto>
  mcpClients(): Promise<McpClientDto[]>
  mcpConnectDesktop(): Promise<McpConnectResultDto>
  mcpConnectCode(): Promise<McpConnectResultDto>
  mcpConnectCodex(): Promise<McpConnectResultDto>
  mcpStatus(): Promise<{ enabled: boolean; active: boolean; connected: number }>
  mcpEnable(enabled: boolean): Promise<{ enabled: boolean; active: boolean; connected: number }>
  mcpStop(): Promise<void>
  diagnostics(): Promise<DiagnosticsDto>
  exportLogs(): Promise<string | null>
  platform: string
}

export interface OnboardPayload {
  root: string
  importFolder: string | null
  teamUrl: string | null
  firstCapture: string | null
}

export interface AppSettingsDto {
  aiSelections?: Record<string, { engine: 'claude' | 'codex'; model: string; effort?: import('core').ReasoningEffort; permission?: import('core').PermissionMode }>
  claudeEffort?: import('core').ReasoningEffort
  codexEffort?: import('core').ReasoningEffort
  theme?: 'system' | 'light' | 'dark'
  uiLanguage?: 'system' | 'ko' | 'en'
  defaultEngine: 'claude' | 'codex'
  autoStart: boolean
  teamSync: 'auto' | 'manual'
  semanticModel?: string
  searchTemplate?: string
  agentBrowser?: string
  claudeModel?: string
  codexModel?: string
  computerUse?: boolean
  workMap?: boolean
  workFiles?: boolean
  workApps?: boolean
  nativeTools?: boolean
  appsOff?: { app: string; label: string }[]
}

export interface FirstSetupDto {
  waiting: boolean
  phase: 'ai' | 'map' | 'filing' | 'retrying' | 'done'
  done: number
  total: number
  stage?: 'capture' | 'organize'
  reason?: string
  retryAt?: number
  startedAt: number
}

export interface ScheduledDto { id: string; botId: string; name: string; goal: string; when: string; lastRunAt?: string }

export interface StudyDto { id: string; botId: string; what: string; where: string[]; ask: string; state: 'offered' | 'studying' | 'review'; findings?: { title: string; description: string; body: string } }

export interface AppUseDto { app: string; label: string; hours: number; days: number; notes: number; on: boolean; icon?: string }

export interface HabitDraftDto { key: string; labels: string[]; times: number; title: string; description: string; body: string; botId?: string }

export interface ArtifactViewDto { name: string; text: string | null }

export interface ModelChoiceDto {
  value: string
  label: string
  detail: string
  efforts?: import('core').ReasoningEffort[]
}

export type BrainConnectionProvider = 'claude' | 'codex' | 'decision'

export interface BrainConnectionInput { baseUrl: string; key: string; model: string }

export interface BrainConnectionDto { provider: BrainConnectionProvider; baseUrl: string; model: string; keyHint: string; usable: boolean }

export interface EngineLoginDto {
  id: 'claude' | 'codex'
  profile?: string
  phase: 'idle' | 'opening' | 'browser' | 'connected' | 'error'
  canOpen: boolean
  message?: string
}

export interface BotTemplateDto { id: string; name: string; purpose: string; label?: string; avatar?: { body: number; face: number; accessory: number; palette: number }; skills?: string[] }
