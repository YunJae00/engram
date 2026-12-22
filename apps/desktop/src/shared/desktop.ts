export interface WorkPreviewDto { id: string; lane: string; title: string; at: number; data?: string; unavailable?: boolean; current?: boolean; activity?: string; captureState?: 'activity' | 'waiting' | 'delayed' | 'ready' | 'unavailable' | 'no-snapshot'; captureReason?: 'screen_recording_denied' | 'capture_unsafe' | 'capture_unavailable' }
export interface DesktopWindowDto { aliases?: string[]; id: string; name: string; foreground?: boolean }
export interface DesktopBindingDto { lane: string; source: string; name: string; readable: boolean; stopped?: boolean; hiddenByEngram?: number }
export interface DesktopNodeDto {
  id: string
  depth?: number
  childCount?: number
  subtreeTruncated?: boolean
  runtimeId?: string
  name: string
  controlType: string
  acceleratorKey?: string
  accessKey?: string
  value?: string | null
  valueTruncated?: boolean
  enabled?: boolean
  offscreen?: boolean
  password?: boolean
  isPassword?: boolean
  actions?: { click?: boolean; type?: boolean; replace?: boolean }
  bounds: { x: number; y: number; width: number; height: number }
}
export interface DesktopObservationDto {
  snapshot: string
  sparseTree?: boolean
  hint?: string
  mode?: 'full' | 'skeleton'
  root?: string
  scope?: 'focus' | 'window'
  nodes: DesktopNodeDto[]
  bounds: { x: number; y: number; width: number; height: number }
  captureBounds?: { x: number; y: number; width: number; height: number }
  protectedBounds?: { x: number; y: number; width: number; height: number }[]
  focusedEditable?: boolean
  focusedControl?: string | null
  truncated?: boolean
  captureSafe?: boolean
}
export interface QuietControlDto {
  runtimeId?: string
  id: string
  state?: { checked?: 'on' | 'off' | 'indeterminate'; selected?: boolean; expanded?: string }
  parent?: string | null
  order?: number
  type: string
  depth?: number
  childCount?: number
  subtreeTruncated?: boolean
  name: string
  value?: string | null
  placeholder?: string | null
  can: { set: boolean; press: boolean; text: boolean; scroll?: boolean; scrollIntoView?: boolean }
  enabled: boolean
  offscreen: boolean
  focused: boolean
  secret: boolean
}
export interface QuietStateDto { foreground: boolean; idleMs: number; minimized: boolean }
export interface QuietObservationDto {
  find?: string
  searchComplete?: boolean
  window: string
  pid: number
  title: string
  identity?: string
  snapshot: string
  sparseTree?: boolean
  hint?: string
  mode?: 'full' | 'skeleton'
  root?: string
  truncated?: boolean
  bounds?: { x: number; y: number; width: number; height: number }
  controls: QuietControlDto[]
  texts: { id: string; text: string; parent?: string | null; order?: number }[]
  skippedControls: number
  skippedTexts: number
  ms: number
  state: QuietStateDto
}
export interface QuietSetResultDto { snapshot?: string; nearby?: { name: string; id: string; runtimeId?: string; enabled: boolean; appeared: boolean }[]; how?: 'ax' | 'typed' | 'focus-key' | 'posted'; message?: string; landed: boolean; exact: boolean; value: string; ms: number; control: string; foregroundChanged: boolean; foregroundRestored?: boolean; foregroundTaken?: boolean }
export interface QuietPressResultDto { landed?: boolean; message?: string; how?: 'ax' | 'typed' | 'focus-key' | 'posted'; satisfied?: boolean | null; pressed: string; control: string; foregroundChanged: boolean; foregroundRestored?: boolean; foregroundTaken?: boolean }
export interface QuietReadResultDto { foregroundChanged?: boolean; foregroundRestored?: boolean; foregroundTaken?: boolean; text: string; chars: number; headClipped: boolean; truncated?: boolean; scope?: string; continuation?: string | null }
export type DesktopEngineId = 'claude' | 'codex'
export interface DesktopControlStatusDto {
  state: 'idle' | 'ready' | 'running' | 'paused' | 'needs-person'
  lane?: string
  name?: string
  reason?: string
  expiresAt?: number
  engine?: DesktopEngineId
  engineLabel?: string
  inputActive?: boolean
  application?: { name: string; bounds: { x: number; y: number; width: number; height: number }; visible: boolean; nativeFrame?: boolean }
  resumable?: boolean
}
export interface DeskHudDto { lane: string; kind: 'confirm' | 'waiting' | 'blocked'; text: string; card?: { task: string; id: string; lang: 'en' | 'ko' } }
export interface DesktopApi {
  desktopPreviews(lane: string): Promise<WorkPreviewDto[]>
  desktopPreviewStreamEvent(lane: string, detail: { event: 'start' | 'live' | 'retry' | 'failed' | 'ended'; reason?: string; attempt?: number }): Promise<void>
  desktopShowApp(lane: string): Promise<void>
  desktopPreviewVisible(lane: string, visible: boolean): Promise<void>
  desktopPreviewStream(lane: string, live: boolean): Promise<void>
  desktopAvailable(): Promise<boolean>
  desktopBindings(): Promise<DesktopBindingDto[]>
  desktopPrepareCapture(lane: string): Promise<string | { denied: 'screen_recording' }>
  desktopCancelCapture(token: string): Promise<void>
  desktopControlStatus(): Promise<DesktopControlStatusDto>
  desktopControlStop(): Promise<void>
  desktopControlResume(): Promise<void>
  desktopOverlayStatus(): Promise<DesktopControlStatusDto>
  desktopHud(): Promise<DeskHudDto | null>
  desktopHudHover(over: boolean): Promise<void>
}
export const SETTINGS_PANES: readonly string[] = [
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent',
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  'ms-settings:privacy-microphone',
]
