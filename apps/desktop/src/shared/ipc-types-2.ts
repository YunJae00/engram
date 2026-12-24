import type { NoteDto, MissionFrameDto, EngineHealthReason, UpdateCheckDto, EngineStatusDto, SweepReportDto, AppSettingsDto, FirstSetupDto, EngineLoginDto, TurnSpeaker } from './types.js'
import type { DesktopControlStatusDto } from './desktop.js'

export interface AbsorbStatusDto {
  pending: number
  total: number
}

export interface GithubConnectResultDto {
  ok: boolean
  detail?: string
}

export interface PendingWorkDto {
  inbox: number
  notes: number
  filing: boolean
}

export interface BrowserTabDto { id: string; url: string; title?: string; active: boolean; loading: boolean }

export type EngramEvent =
  | { type: 'room:changed'; room: string; added?: string }
  | { type: 'room:window'; rooms: string[] }
  | { type: 'room:pick'; room: string }
  | { type: 'agent:tabs'; lane: string; tabs: BrowserTabDto[] }
  | { type: 'desktop:preview'; frames: import('./desktop.js').WorkPreviewDto[] }
  | { type: 'desktop:changed' }
  | { type: 'desktop:visibility'; visible: boolean }
  | { type: 'desktop:control'; control: DesktopControlStatusDto }
  | { type: 'desktop:pointer'; x: number; y: number; press?: boolean }
  | { type: 'desktop:hud'; hud: import('./desktop.js').DeskHudDto | null }
  | { type: 'vault:changed' }
  | { type: 'notes:delta'; upserts: NoteDto[]; removed: string[] }
  | { type: 'filing:start' }
  | { type: 'filing:done' }
  | { type: 'mcp:autoconnected'; targets: string[] }
  | { type: 'semantic:error'; detail: string }
  | { type: 'engines:detected' }
  | { type: 'models:changed' }
  | { type: 'accounts:changed'; accounts: import('./account-profiles.js').AccountProfiles }
  | { type: 'engines:login'; login: EngineLoginDto }
  | { type: 'sweep:start' }
  | { type: 'sweep:job'; job: string; index: number; total: number }
  | { type: 'sweep:done'; report: SweepReportDto }
  | { type: 'sweep:error'; message: string }
  | { type: 'chat:token'; channel: string; text: string; reset?: boolean; by?: TurnSpeaker }
  | { type: 'chat:first'; channel: string; id: string; key: string; text: string; by?: TurnSpeaker }
  | {
      type: 'chat:done'
      channel: string
      text: string
      id?: string
      key?: string
      evidence?: import('core').TurnEvidence
      files?: import('core').FileCard[]
      by?: TurnSpeaker
      options?: string[]
      resend?: boolean
      stop?: string
    }
  | { type: 'chat:error'; channel: string; message: string; kind?: EngineHealthReason; provider?: string; by?: TurnSpeaker }
  | { type: 'firstSetup:changed'; status: FirstSetupDto }
  | { type: 'agent:live'; on: boolean; url?: string; lane?: string }
  | { type: 'agent:lanes'; lanes: string[] }
  | { type: 'agent:taken'; lanes: string[] }
  | { type: 'agent:pointer'; x: number; y: number; kind: 'move' | 'press' }
  | { type: 'agent:frame'; data: string; width: number; height: number; url: string; lane: string; page: string }
  | { type: 'mission:frame'; frame: MissionFrameDto }
  | { type: 'bot:step'; channel: string; line: string }
  | { type: 'bot:remembered'; channel: string; botId: string; added: number; touched: number }
  | { type: 'bots:changed' }
  | { type: 'tasks:changed' }
  | { type: 'inbox:changed'; botId: string }
  | { type: 'task:notice'; message: string; foreground?: { lane: string; app: string } }
  | { type: 'bot:continue'; channel: string; botId: string }
  | { type: 'bot:working'; channel: string; working: boolean; guest?: true }
  | { type: 'bot:observed'; channel: string }
  | {
      type: 'routine:submit'
      routineId: string
      channel?: string
      name: string
      filled: { label: string; text: string }[]
      host: string | null
      canRemember: boolean
    }
  | { type: 'routine:passed'; routineId: string; host: string }
  | { type: 'press:ask'; channel: string; words: string; host: string | null }
  | { type: 'note:open'; id: string }
  | { type: 'bot:quick'; botId: string; message: string; attachments?: string[] }
  | { type: 'bot:scheduled'; botId: string; message: string }
  | { type: 'bot:quiet'; botId: string }
  | { type: 'speech:heard'; room: string; text: string; final: boolean }
  | { type: 'speech:listening'; room: string | null; pill?: true }
  | { type: 'pill:open'; room: string | null }
  | { type: 'pill:setup'; item: import('./voice-setup.js').SetupItem | null }
  | { type: 'speech:fetch'; percent: number | null }
  | { type: 'speech:failed'; room: string; pill?: true; cause: import('./ipc-types-3.js').SpeechCause }
  | { type: 'brain:setup' }
  | { type: 'settings:changed'; settings: AppSettingsDto }
  | { type: 'notices:changed' }
  | { type: 'import:progress'; done: number; total: number }
  | { type: 'engines:changed'; engines: EngineStatusDto[] }
  | { type: 'update:changed'; update: UpdateCheckDto }
  | { type: 'engine:health'; id: string; healthy: boolean; reason?: EngineHealthReason }
  | { type: 'window:fullscreen'; value: boolean }
  | { type: 'window:focus'; value: boolean }
  | { type: 'routine:chat'; routineId: string; botId: string; name: string; message: string }
  | { type: 'routine:step'; routineId: string; channel?: string; index: number; total: number; label: string }
  | { type: 'routine:wall'; routineId: string; channel?: string; wall: 'login' | 'captcha' }
  | { type: 'routine:logged'; routineId: string; channel?: string; name: string; outcome: 'done' | 'failed' | 'aborted'; cardId?: string; error?: string }
  | { type: 'vault:ready' }
  | { type: 'vault:error'; message: string; root: string }

export type AgentInputDto =
  | {
      kind: 'mouse'
      type: 'pressed' | 'released' | 'moved' | 'wheel'
      x: number
      y: number
      button?: 'left' | 'right' | 'middle' | 'none'
      clicks?: number
      modifiers?: number
      deltaX?: number
      deltaY?: number
    }
  | { kind: 'key'; type: 'down' | 'up'; key: string; code: string; keyCode: number; text?: string; modifiers?: number }
  | { kind: 'text'; text: string }

export interface NativeSurfaceDto { lane: string; page?: string; x: number; y: number; width: number; height: number; clip?: { x: number; y: number; width: number; height: number } }
