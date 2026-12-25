import type { CharacterId } from '../../../../packages/core/src/bot-character.js'
import type { InviteReason } from '../../../../packages/core/src/friend-invite.js'
import type { NoteDto, CardDto, InboxDto, BotDto, BotTurnDto, RoutineBlockDto, UpdateCheckDto, EngineStatusDto, DelegatedTaskDto, ChatRequestDto, ChatAttachmentDto, ChatAttachmentPreviewDto, SweepReportDto, SearchHitDto, BrainFabricDto, AbsorbStatusDto, PendingWorkDto, EngramEvent, AgentInputDto, NativeSurfaceDto, BrowserTabDto, RoomJobsDto, RoomLineDto } from './types.js'
import type { DesktopApi } from './desktop.js'
import type { DevelopersApi } from './developers.js'

export type SpeechState = 'ready' | 'download' | 'unavailable'

export interface EngramApi extends DesktopApi, DevelopersApi {
  artifactReveal(id: string): Promise<void>
  artifactOpen(id: string): Promise<void>
  artifactRead(id: string): Promise<ArtifactViewDto>
  nativeEnabled(): Promise<boolean>
  nativeFocusShell(): void
  nativeLayout(surfaces: NativeSurfaceDto[]): Promise<void>
  nativeSnapshot(lane: string, page?: string): Promise<string | null>
  agentWatch(on: boolean): Promise<{ on: boolean; url?: string }>
  agentInput(input: AgentInputDto, lane: string): Promise<void>
  agentGo(url: string, lane?: string): Promise<void>
  agentRefresh(): Promise<void>
  agentHistory(lane: string): Promise<{ back: boolean; forward: boolean }>
  agentNavigate(lane: string, direction: 'back' | 'forward' | 'reload'): Promise<void>
  agentResize(lane: string, width: number, height: number): Promise<void>
  agentLane(lane: string): Promise<{ on: boolean; url?: string }>
  agentLanes(): Promise<string[]>
  agentTaken(): Promise<string[]>
  agentHold(lane: string, on: boolean): Promise<void>
  aiCheck(): Promise<void>
  agentTab(lane: string, id: string): Promise<void>
  agentState(): Promise<{ on: boolean; url?: string; lane?: string; tabs?: BrowserTabDto[] }>
  listNotes(): Promise<NoteDto[]>
  listCards(): Promise<CardDto[]>
  inboxList(): Promise<InboxDto>
  sweep(): Promise<SweepReportDto>
  brainFabric(): Promise<BrainFabricDto>
  chatAbort(channel?: string): Promise<void>
  speechListen(room: string | null, korean: boolean): Promise<void>
  speechState(): Promise<SpeechState>
  chatActive(): Promise<string[]>
  eventsWaiting(): Promise<void>
  chatSay(channel: string, text: string, attachments?: string[], re?: string): Promise<{ ok: boolean; reply?: string; action?: 'stop'; inbox?: string; waits?: boolean }>
  queueList(room: string): Promise<string[]>
  botsList(): Promise<BotDto[]>
  botsRoster(room: string): Promise<string[]>
  settingsOpen(): Promise<void>
  siteIcon(origin: string, shortcut?: boolean): Promise<string | null>
  botCreate(input: { name: string; purpose?: string; character?: CharacterId }): Promise<BotDto>
  botTranscript(id: string): Promise<BotTurnDto[]>
  botTranscriptPage(id: string, before: number, limit?: number): Promise<BotTurnDto[]>
  botUpdate(id: string, patch: Partial<Pick<BotDto, 'name' | 'purpose' | 'avatar' | 'label' | 'hidden' | 'notify' | 'skills' | 'templateId'>> & { primary?: boolean }): Promise<BotDto>
  tasksList(): Promise<DelegatedTaskDto[]>
  firstSetupStatus(): Promise<FirstSetupDto>
  firstSetupSkip(): Promise<void>
  taskDecide(id: string, approvalId: string, answer: 'approve' | 'approve-task' | 'decline'): Promise<void>
  roomsList(): Promise<import('core').ListRows>
  roomJobs(room: string): Promise<RoomJobsDto>
  retryPart(job: string, part: string): Promise<{ ok: boolean; reason?: string }>
  roomCreate(members: string[]): Promise<string | null>
  roomLine(room: string): Promise<RoomLineDto>
  friendInvite(): Promise<FriendSheetDto>
  friendAccept(text: string): Promise<FriendSheetDto | null>
  friendShared(room?: string): Promise<import('core').SharedView>
  friendPoke(room: string): Promise<'online' | 'offline'>
  personKnown(): Promise<string[]>
  botProfile(id: string): Promise<import('core').BotProfile | null>
  roomOpen(room: string): Promise<void>
  roomShow(room: string | null): Promise<boolean>
  roomWindows(): Promise<string[]>
  roomSend(room: string, text: string, attachments: string[]): Promise<boolean>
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
    brainConnectionGet(provider: ConnectionTarget): Promise<BrainConnectionDto | null>
    brainConnectionSet(provider: ConnectionTarget, input: BrainConnectionInput): Promise<BrainConnectionDto | { error: ConnectionCode }>
    brainConnectionTest(provider: ConnectionTarget, input: BrainConnectionInput): Promise<{ ok: true } | { error: ConnectionCode }>
    brainConnectionClear(provider: ConnectionTarget): Promise<void>
    accountProfiles(): Promise<import('./account-profiles.js').AccountProfiles>
    accountProfileStates(): Promise<import('./account-profiles.js').AccountProfileState[]>
    accountProfileAdd(provider: 'claude' | 'codex', name: string): Promise<import('./account-profiles.js').AccountProfiles>
    accountProfileUse(provider: 'claude' | 'codex', id: string): Promise<void>
  onEvent(listener: (event: EngramEvent) => void): () => void
  closeVoice(): void
  escapeVoice(): void
  voiceLayout(height: number): Promise<void>
  voiceSay(text: string): Promise<boolean>
  voiceState(): Promise<{ room: string | null; listening: boolean; setup: import('./voice-setup.js').SetupItem | null }>
  setupMissing(): Promise<import('./voice-setup.js').SetupItem[]>
  voiceShortcutTaken(): Promise<boolean>
  resetApp(): Promise<boolean>
  toggleVoice(): Promise<void>
  pathForFile(file: File): string
  chatSend(request: ChatRequestDto): Promise<void>
  chatAttach(name: string, data: Uint8Array): Promise<ChatAttachmentDto>
  chatAttachmentPreview(id: string): Promise<ChatAttachmentPreviewDto>
  chatAttachmentCopy(id: string): Promise<void>
  copyText(text: string, html?: string): Promise<void>
  activityGet(): Promise<boolean>
  reportLongTask(ms: number): void
  dimTitleBar(on: boolean): void
  titleBarOnList(on: boolean): void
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
  platform: string
}

export interface OnboardPayload {
  root: string
  importFolder: string | null
  teamUrl: string | null
  firstCapture: string | null
  personName: string
}

export interface AppSettingsDto {
  aiSelections?: Record<string, { engine: 'claude' | 'codex'; model: string; effort?: import('core').ReasoningEffort; permission?: import('core').PermissionMode }>
  claudeEffort?: import('core').ReasoningEffort
  codexEffort?: import('core').ReasoningEffort
  theme?: 'system' | 'light' | 'dark'
  personName?: string
  uiLanguage?: 'system' | 'ko' | 'en'
  defaultEngine: 'claude' | 'codex'
  autoStart: boolean
  teamSync: 'auto' | 'manual'
  semanticModel?: string
  agentBrowser?: string
  claudeModel?: string
  codexModel?: string
  workMap?: boolean
  workFiles?: boolean
  workApps?: boolean
  nativeTools?: boolean
  appsOff?: { app: string; label: string }[]
}

export type FriendCodeDto = { code: string; link: string; qr: string; expires: string }
export type FriendSheetDto = FriendCodeDto | { added: string } | { refused: InviteReason }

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


export interface AppUseDto { app: string; label: string; hours: number; days: number; notes: number; on: boolean; icon?: string }

export interface ArtifactViewDto { name: string; text: string | null }

export interface ModelChoiceDto {
  value: string
  label: string
  detail: string
  efforts?: import('core').ReasoningEffort[]
}

export type BrainConnectionProvider = 'claude' | 'codex'

export type ConnectionTarget = BrainConnectionProvider | 'hands'

export type ConnectionCode = 'address' | 'addressParts' | 'key' | 'model' | 'modelMissing' | 'wire' | 'storage' | 'otherAccount' | 'accountChanged' | 'refused' | 'status' | 'incomplete' | 'unreachable' | 'failed'

export type SpeechCause = 'microphone' | 'download' | 'unavailable' | 'failed'

export interface BrainConnectionInput { baseUrl: string; key: string; model: string; wire?: BrainConnectionProvider }

export interface BrainConnectionDto { provider: ConnectionTarget; baseUrl: string; model: string; keyHint: string; usable: boolean; wire?: BrainConnectionProvider }

export interface EngineLoginDto {
  id: 'claude' | 'codex'
  profile?: string
  phase: 'idle' | 'opening' | 'browser' | 'connected' | 'error'
  canOpen: boolean
  message?: string
}
