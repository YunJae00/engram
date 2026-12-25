import type { CharacterId } from '../../../../packages/core/src/bot-character.js'

export interface NoteDto {
  id: string
  title: string
  status: 'current' | 'superseded' | 'disputed' | 'draft' | 'archived'
  type: string
  decay: 'evergreen' | 'slow' | 'fast' | 'ephemeral'
  badge: string
  happened_at?: string
  timeline: 'pinned' | 'inferred' | 'ignore'
  owner?: string
  created: string
  updated: string
  supersedes: string[]
  derived_from: string[]
  link_reasons?: Record<string, string>
  source?: string
  context?: string
  last_recalled?: string
  open_loop?: boolean
  activation: number
  excerpt: string
}

export interface CardDto {
  id: string
  cardType: 'new-note' | 'supersede' | 'conflict' | 'stale' | 'merge' | 'chronology'
  targets: string[]
  rationale: string
  proposed: string
  status: 'proposed' | 'approved' | 'rejected' | 'dismissed'
  created: string
}

export interface InboxDto {
  files: { name: string; preview: string }[]
  failures: { kind: string; inputKey: string; error: string }[]
}

export interface MissionFrameDto {
  lane: string
  on: boolean
  url?: string
  data?: string
  at?: number
}

export type EngineHealthReason = 'auth' | 'quota' | 'rate' | 'outage' | 'network' | 'timeout' | 'crash' | 'unknown'

export interface EngineHealthDto {
  healthy: boolean
  reason?: EngineHealthReason
}

interface ScheduleDto {
  days: number[]
  hour: number
  minute: number
  on?: string
}

interface BotTaskDto {
  id: string
  name: string
  goal: string
  lastRunAt?: string
  schedule?: ScheduleDto
  routineId?: string
}

export interface BotDto {
  id: string
  name: string
  purpose: string
  createdAt: string
  lastMessage?: { role: 'user' | 'assistant'; text: string; at: string }
  webSites?: { origin: string; visits: number }[]
  tasks?: BotTaskDto[]
  avatar?: { body: number; face: number; accessory: number; palette: number } | { image: string } | { tint: number } | { character: CharacterId }
  label?: string
  primary?: true
  hidden?: true
  notify?: 'all' | 'attention' | 'off'
  skills?: string[]
  templateId?: string
  updatedAt?: string
}

export interface BotTurnDto {
  role: 'user' | 'assistant'
  text: string
  progress?: boolean
  work?: string[]
  at: string
  attachments?: string[]
  by?: TurnSpeaker
  key?: string
  job?: string
  part?: string
  sent?: ChatTurnDto['sent']
}

export type RoutineBlockDto = 'already-ran-today' | 'unfinished-write'

export interface UpdateCheckDto {
  state: 'current' | 'downloading' | 'ready' | 'available' | 'checking-unavailable' | 'error'
  version?: string
  selfInstalls: boolean
  percent?: number
  message?: string
}

export interface EngineStatusDto {
  id: string
  installed: boolean
  loggedIn: boolean
  conclusive?: boolean
  desktopToolIsolation?: boolean
  healthy?: boolean
  healthReason?: EngineHealthReason
}

export interface ChatTurnDto {
  id?: string
  at?: string
  role: 'user' | 'assistant'
  text: string
  progress?: boolean
  work?: string[]
  attachments?: string[]
  evidence?: import('core').TurnEvidence
  scheduled?: boolean
  aside?: boolean
  error?: boolean
  errorKind?: string
  provider?: string
  files?: import('core').FileCard[]
  by?: TurnSpeaker
  mentions?: string[]
  re?: string
  options?: string[]
  turn?: string
  key?: string
  job?: string
  part?: string
  inbox?: string
  unresolved?: boolean
  event?: import('core').RoomEvent
  card?: import('core').CardMark
  heard?: import('core').HeardMark
  sent?: { job: string; parts: string[]; to?: TurnSpeaker; helpers?: number; state: RoomPartState }
}

export type RoomPartState = 'queued' | 'running' | 'done' | 'partial' | 'failed' | 'waiting' | 'stopped'

export interface RoomPartDto {
  id: string
  receiver?: TurnSpeaker
  helper?: number
  brief: string
  state: RoomPartState
  result?: string
  owner?: string
  asked?: import('core').FriendPartState
  own?: true
  covers?: string
  step?: string
  steps?: string[]
  cause?: import('core').PartCause
  nothing?: true
  retry?: true
  under?: string
  children?: RoomPartDto[]
}

export interface RoomLineDto { next: string[]; away: string[] }

export interface RoomJobsDto {
  jobs: { id: string; parts: RoomPartDto[] }[]
  waiting?: string[]
}

export interface TurnSpeaker { id: string; name: string }

export interface DelegatedTaskDto {
  id: string
  goal: string
  botId: string
  state: 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped'
  turns: number
  work?: number
  createdAt: string
  updatedAt: string
  finishedAt?: string
  question?: string
  approvals: { id: string; words: string; host: string; url: string; at: string; answer?: 'approve' | 'approve-task' | 'decline'; settled?: boolean; ended?: 'expired' | 'closed' }[]
  result?: string
  log: { at: string; line: string }[]
  awaitingEmployees?: boolean
}

export interface ChatRequestDto {
  engineId: string
  message: string
  history: ChatTurnDto[]
  attachments?: string[]
  channel?: string
  botId: string
  scheduled?: boolean
  context?: string
  turn?: string
  re?: string
  pill?: true
}

export interface ChatAttachmentDto {
  id: string
  name: string
  size: number
}

export interface ChatAttachmentPreviewDto extends ChatAttachmentDto {
  mime?: string
  data?: Uint8Array
  text?: string
  truncated?: boolean
}

export interface SweepReportDto {
  executed: number
  skipped: number
  failed: number
  deferred: number
  briefWritten: boolean
  haltReason?: 'quota' | 'auth' | 'outage'
}

export interface SearchHitDto {
  id: string
  title: string
  status: string
  badge: string
}

export interface SyncStatusDto {
  state: 'clean' | 'ahead' | 'behind' | 'diverged' | 'no-remote' | 'error'
  ahead: number
  behind: number
  conflictCards?: number
  remote?: string
}

export interface BrainFabricDto {
  edges: { a: string; b: string; w: number }[]
}
