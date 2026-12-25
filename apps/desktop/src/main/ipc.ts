import { finishProgress, progressWork, saidSoFar, shownAt } from './conversation-progress.js'
import { availableMemory } from './available-memory.js'
import { botHistory, quickPrimary } from './quick-bot.js'
import { checkpointsMoved, readResume, turnRecord } from './record-store.js'
import { laneTabs, registerBrowserTabs, selectTab } from './browser-tabs.js'
import { registerAsideIpc } from './aside-ipc.js'
import { liveJobs, stopper } from './turn-stop.js'
import { watchDeskHud } from './desk-hud.js'
import { closeFollowUps, dropFollowUps, followUp, followUpSaid, openFollowUps, readingFollowUps, takeFollowUps, takeNotes } from './midstream-followup.js'
import { answering, notePartStep, onPartStep, takeAsides, turnGoals, turnIds, workSoFar } from './turn-state.js'
import type { EngineStatusDto, FriendSheetDto, RoomLineDto } from '../shared/types.js'
import { synchronizeFilingProbe } from './vault.js'
import { roomTalk, withContext } from './room-talk.js'
import {
  withoutSecrets,
  noteActivation,
  appendBotTurn,
  keptTurn,
  putTurn,
  resultKey,
  type BotTurn,
  newTurnId,
  roomTurns,
  roomNote,
  replyNote,
  changeRooms,
  newRoom,
  roomView,
  mentionRoster,
  badgeOf,
  classifyEngineError,
  engineBackoff,
  EngineCallError,
  EMPTY_REPLY,
  QuotaError,
  AuthError,
  engineCwd,
  listCards,
  pauseKept,
  readRuns,
  type ScheduleDeps,
  teamFiles,
  lateOwed,
  peerHistory,
  sendPeer,
  resultOwed,
  backgroundOpen,
  jobEnded,
  loadBots,
  isFriendLink,
  LINK_CHARS,
  INVITE_REASONS,
  shownCode,
  recordBotSites,
  addNotice,
  changeNotices,
  noticeText,
  createBot,
  updateNotice,
  loadAbsorbState,
  loadState,
  writeCapture,
  noteTitle,
  processCapture,
  readBotTranscript,
  shownFacts,
  botProfile,
  PERSON_MEMORY,
  ownerCard,
  sharedView,
  readFriends,
  readOutbox,
  type SharedView,
  fileText,
  priorOutputLines,
  fillSlots,
  hostOf,
  ruleCovers,
  ruleFor,
  renameBot,
  titleFromMessage,
  isUntitledBotName,
  secretsIn,
  safeAddress,
  listRoutines,
  listSkills,
  annotateStaleCards,
  recordSkillUse,
  readSkillsLedger,
  successfulTurnSteps,
  listTasks,
  openItems,
  syncPersonNote,
  routineBlock,
  runRoutine,
  sweep,
  type Engine,
  type GatedAction,
  type JobFailure,
  type Note,
  type RoutineRunResult,
  type RunReport,
  type ViewLines,
  appendAudit,
  type AuditKind,
  routineTaskPrompt,
  markRoutineRun,
  type Routine,
  type TurnStep,
  sessionShape,
  type PermissionMode,
  type NativeTools,
  type AgentTool,
  type FileCard,
  type AgentLoopResult,
  LEAD_FOREGROUND_MS,
  deskRanNote,
} from 'core'
import { randomUUID } from 'node:crypto'
import { activitySummary } from './activity-watch.js'
import { fromApp } from './notification-watch.js'
import { flog } from './flog.js'
import { siteIcon } from './site-icons.js'
import { botPreviews, botUpdate } from './bot-previews.js'
import { readBotTranscriptPage } from 'core/src/bot-transcript'
import { rememberTurn, sortOldFacts, taskRecall, turnRunning } from './bot-memory.js'
import { approvalsStore } from './approvals.js'
import { preferencesChat } from './preferences-chat.js'
import { tierPurpose } from './engine-claude.js'
import { loadBrainConnections } from './brain-connections.js'
import { registerConnectionIpc } from './brain-connection-ipc.js'
import { handsPlan } from './hands-model.js'
import { startedNothing, USE_APP } from './desk-loop-tool.js'
import { connectEngine, disconnectEngine, engineLogins, cancelEngineLogin, reopenEngineLogin } from './engine-signin.js'
import { engineStates } from './vault.js'
import { registerAccountIpc } from './account-ipc.js'
import { closeEngineSession, cloudEngine } from './engine-cloud.js'
import { runNow, startStanding } from './standing.js'
import { peekWatch } from './task-watch.js'
import { keepTask, WATCHABLE } from './watch-files.js'
import { taskRunner, type TaskTurn, type TurnOutcome } from './task-runner.js'
import { canLearnTurn } from './task-result-state.js'; import { leadOf, teamRunner } from './team-runner.js'
import { partWrote, peerWork } from './part-tools.js'
import { activeAccountProfile } from './account-profiles.js'
import { arrived, hearArrivals, roomNames, taskArrival, turnArrival, untold } from './arrivals.js'
import { awayReady, vaultIo } from './away-summary.js'
import { isKorean } from './task-closing.js'
import { startWorkMap, workMapShortcuts } from './work-map-job.js'
import { learnFromAnswer, workGuide } from './work-guide-learn.js'
import { startFirstFiling } from './first-filing.js'
import { registerFirstSetupIpc } from './first-setup.js'
import { meaningScores, skillShortlist } from './meaning.js'
import { setTimeout as delay } from 'node:timers/promises'
import { answer, greet, makePart, type AnswerOptions } from './answer.js'
import { botNativeTools, commandSandbox, deliverOutputs, withFiles, rememberWorkFolder, workFolderFor } from './native-tools.js'
import { takeTurnScripts, type TurnScript } from './turn-scripts.js'
import { agentBrowserAvailable, armIdleClose, DEFAULT_LANE, holdAgentBrowser, laneLastUrl, openLanes, watchOpenLanes, workOnLane } from './agent-browser.js'
import { forgetPermissionGiveUp, permissionCardShown, permissionsOff, permissionWaiting, registerPermissionCardIpc } from './desktop-permission-state.js'
import { registerSpeechIpc, type Voice } from './speech.js'
import { appDesk } from './desk-port.js'
import { connectorAddressRule, connectorClient } from './connectors.js'
import { connectorSecrets } from './connector-secrets.js'
import { friendDesk, friendStanding, qrImage } from './friends.js'
import { OWNER_MS } from './friend-answer.js'
import { friendRoom, isRoom } from '../shared/rooms.js'
import { botChannel, botOfPlace, placeOf, roomOfChannel, workChannel } from '../shared/place.js'
import { signInFor } from './page-sign-in.js'
import { livePartRooms, roomJobs } from './room-jobs.js'
import { isOwnRoom, lookAt, readList, seeLanded, storedSeen, unsee } from './rooms.js'
import { showUnread } from './unread-badge.js'
import { closeRoom, onRoomFocus, onRoomWindows, openRoom, roomFocused, roomWindows, showInMain } from './room-window.js'
import { friendLoopback, friendWindowTransport } from './friend-window.js'
import { appOffice } from './office-port.js'
import { artifactDirectory, linkedOutputs, taskOutputs, taskRoot } from './file-work.js'
import { appFileHost, registerArtifactIpc } from './file-host.js'
import { fullMenu, noteSearch } from './tool-kit.js'
import { workEvidenceTools } from './work-evidence.js'
import { appImage, chatAttachmentIds, chatAttachmentText, readAttachment, readChatAttachments, registerChatAttachmentIpc, saveChatAttachment } from './chat-attachments.js'
import { messageWords, withAttached } from 'core/src/attached-names'
import { repainted } from './avatar-image.js'
import { assertDesktopChatEngine, assertDesktopTurnNotStopped, setDesktopEngineResolver, stopDesktopControl, stopDesktopForLane, endDesktopTurn } from './desktop-control.js'
import { endQuietTurn } from './desktop-quiet.js'
import { botChatRequest } from './chat-request.js'
import { aiSelection, brainName, chatEngine, isLimited, limitedAt, noteLimited, rememberSelections, withModel } from './ai-selection.js'
import { claudeRetryAfterMs, signInMessage, threadKorean, usageLimitMessage } from './usage-limit.js'
import { withModelCallContext } from './model-call-metrics.js'
import { asBackground, inCallerSlot, withTurnPriority } from './worker-pool.js'
import { releaseDesktop, setDesktopLaneWorking } from './desktop-access.js'
import { removeScheduled } from './notices-ipc.js'
import { appCourier } from './app-courier.js'
import { countedCourier, pageDown } from './page-reads.js'
import { agentViewGo, agentViewInput, agentViewState, handBack, takenLanes, laneState, lookAtLane, refreshAgentView, resetLaneView, startAgentView, takeOver, watchAgentView } from './agent-view.js'
import { browserHistory, browserNavigate, browserResize } from './browser-navigation.js'
import { clearApplicationWork } from './application-work.js'
import { titleFor, titleWords } from './bot-title.js'
import { installClaudeRuntime, CLAUDE_INSTALL_HELP } from './claude-runtime.js'
import { loadSettings, onSettingsSaved, updateSettings } from './settings.js'
import { routineDriver } from './routine-driver.js'
import { routineRecovery, startRoutineChat, type RoutineRunReply, type RoutineStartOptions } from './routine-chat.js'
import { app, ipcMain, powerMonitor, shell } from 'electron'
import { open, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type {
  AgentInputDto,
  EngramEvent,
  ChatRequestDto,
  NoteDto,
  SweepReportDto,
} from '../shared/types.js'
import { holdWaiting, stillWaiting } from './waiting-events.js'
import { visibleGates } from '../shared/task-waits.js'
import { broadcast, tapBroadcast, engineDto, markEngineOk, noteEngineFailure, noteRunOutcome, revalidateEngines } from './engine-health.js'
import { semanticQuery, semanticQueryIfLive } from './semantic.js'
import { syncSessionContext } from './session-context.js'
import { tIn } from '../renderer/src/i18n.js'
import type { VaultContext } from './vault.js'

function plainExcerpt(body: string): string {
  return body
    .replace(/^#.*$/m, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/`(.+?)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .trim()
    .slice(0, 120)
}

export function toDto(note: Note): NoteDto {
  return {
    id: note.front.id,
    title: noteTitle(note),
    status: note.front.status,
    type: note.front.type,
    decay: note.front.decay,
    badge: badgeOf(note),
    happened_at: note.front.happened_at,
    timeline: note.front.timeline,
    owner: note.front.owner,
    created: note.front.created,
    updated: note.front.updated,
    supersedes: note.front.supersedes,
    derived_from: note.front.derived_from,
    link_reasons: note.front.link_reasons,
    source: note.front.source,
    context: note.front.context,
    last_recalled: note.front.last_recalled,
    open_loop: note.front.open_loop,
    activation: noteActivation(note),
    excerpt: plainExcerpt(note.body),
  }
}

function toReport(report: RunReport & { briefWritten?: boolean }): SweepReportDto {
  return {
    executed: report.executed,
    skipped: report.skipped,
    failed: report.failed.length,
    deferred: report.deferred,
    briefWritten: report.briefWritten ?? false,
    ...(report.haltReason ? { haltReason: report.haltReason } : {}),
  }
}

let lastFailures: JobFailure[] = []
const heardLinks: string[] = []
let hearLink: ((link: string) => Promise<void>) | undefined
export function friendLinkOpened(link: string): void {
  if (!isFriendLink(link) || link.length > LINK_CHARS) return
  if (hearLink) void hearLink(link).catch(error => flog('friends', error))
  else heardLinks.push(link)
}

let draining = false
let manualSweepInFlight = false
let initialFilingWaiters = 0
let stopRequested = false

export {
  broadcast,
  noteRunOutcome,
  revalidateEngines,
  startEngineWatch,
} from './engine-health.js'

export const LIBRARIAN_RUN_OPTS = { concurrency: 1 } as const

export async function uiLang(): Promise<'ko' | 'en'> {
  const chosen = (await loadSettings()).uiLanguage
  return (chosen === 'system' ? app.getLocale() : chosen).startsWith('ko') ? 'ko' : 'en'
}

async function viewLines(): Promise<ViewLines> {
  const lang = await uiLang()
  return { digest: tIn(lang, 'views.digest'), accumulated: tIn(lang, 'views.accumulated'), cooling: tIn(lang, 'views.cooling'), orphans: tIn(lang, 'views.orphans'), nothing: tIn(lang, 'views.nothing'), brief: tIn(lang, 'views.brief'), upcoming: tIn(lang, 'views.upcoming'), review: tIn(lang, 'views.review'), members: tIn(lang, 'views.members') }
}

const MESSAGE_CHARS = 2_000

function refuseLongMessage(typed: string, korean: boolean): void {
  if (typed.trim().length > MESSAGE_CHARS) throw new Error(tIn(korean ? 'ko' : 'en', 'chat.tooLong'))
}

type LeadJob = Pick<AnswerOptions, 'tools' | 'context' | 'tokenBudget' | 'skills' | 'resume' | 'guided' | 'memory' | 'onScreen' | 'result' | 'native' | 'deadlineMs'>
type LeadJobInput = Required<Pick<LeadJob, 'tools' | 'context' | 'skills' | 'guided'>> & Pick<LeadJob, 'tokenBudget' | 'resume' | 'native'> & { reportTurn: boolean; foreground: boolean; memory: string; onScreen: string }

export function screenLine(open: { on: boolean; url?: string }, previousUrl: string | undefined): string {
  if (open.on && open.url && open.url !== 'about:blank') return `On screen right now: the browser is open at ${open.url}, the same window as last turn.`
  return previousUrl && /^https?:\/\//i.test(previousUrl) ? `The browser for this conversation has closed; its last address was ${JSON.stringify(previousUrl)}.` : ''
}

export function leadJobOptions(input: LeadJobInput): LeadJob {
  const { tools, context, tokenBudget, skills, reportTurn, foreground, resume, guided, memory, onScreen, native } = input
  return {
    tools,
    context,
    tokenBudget,
    skills: async () => reportTurn ? [] : await skills(),
    ...(resume ? { resume } : {}),
    guided,
    ...(memory ? { memory } : {}),
    ...(onScreen ? { onScreen } : {}),
    ...(reportTurn ? { result: true } : {}),
    ...(foreground ? { deadlineMs: LEAD_FOREGROUND_MS } : {}),
    ...(native && !reportTurn ? { native } : {}),
  }
}

const homeFolders = (): string[] => (['documents', 'desktop', 'downloads'] as const).map(name => app.getPath(name))
const OUTAGE_RESEND_MS = 15_000

let pipelineRunning = false
let pipelineQueued = false

export function isLibrarianBusy(): boolean {
  return pipelineRunning || draining || manualSweepInFlight || initialFilingWaiters > 0
}

export async function runExclusiveFiling<T>(ctx: VaultContext, run: () => Promise<T>): Promise<T> {
  if (isLibrarianBusy()) throw new Error('Filing is already running. Please wait for the current pass to finish.')
  manualSweepInFlight = true
  broadcast({ type: 'filing:start' })
  try { return await run() }
  finally {
    manualSweepInFlight = false
    broadcast({ type: 'filing:done' })
    broadcast({ type: 'vault:changed' })
    scheduleAutoTidy(ctx)
  }
}

const CAPTURE_GRACE_MS = 7_000
let graceTimer: NodeJS.Timeout | null = null

function runPipelineSoon(ctx: VaultContext, message: string): void {
  if (ctx.engines.length === 0) return
  if (graceTimer) clearTimeout(graceTimer)
  graceTimer = setTimeout(() => {
    graceTimer = null
    runPipelineAsync(ctx, message)
  }, CAPTURE_GRACE_MS)
}

export function runPipelineAsync(ctx: VaultContext, message: string): void {
  if (ctx.engines.length === 0) return
  if (draining || manualSweepInFlight || initialFilingWaiters > 0) { scheduleAutoTidy(ctx); return }
  if (pipelineRunning) {
    pipelineQueued = true
    return
  }
  startPipeline(ctx, message)
}

function startPipeline(ctx: VaultContext, message: string): void {
  if (pipelineRunning) {
    pipelineQueued = true
    return
  }
  pipelineRunning = true
  broadcast({ type: 'filing:start' })
  const runEngine = ctx.engines[0]
  void processCapture(ctx.paths, ctx.engines, LIBRARIAN_RUN_OPTS)
    .then(async (report) => {
      lastFailures = report.failed
      noteRunOutcome(ctx, report, runEngine)
      if (report.haltReason || report.deferred > 0) broadcast({ type: 'sweep:done', report: toReport(report) })
      if (!ctx.git) return
      await ctx.git.autoCommit(message).catch(() => undefined)
    })
    .catch((err) => {
      flog('capture-pipeline', err)
      lastFailures = [
        { kind: 'J1', inputKey: 'capture pipeline', error: err instanceof Error ? err.message : String(err) },
      ]
    })
    .finally(() => {
      pipelineRunning = false
      broadcast({ type: 'filing:done' })
      broadcast({ type: 'vault:changed' })
      scheduleAutoTidy(ctx)
      if (pipelineQueued) {
        pipelineQueued = false
        runPipelineAsync(ctx, 'librarian: queued captures')
      }
    })
}

let commitTimer: NodeJS.Timeout | null = null
let commitPending = 0
const COMMIT_SETTLE_MS = 3_000

function autoCommit(ctx: VaultContext, message: string): void {
  if (!ctx.git) return
  commitPending++
  const pending = commitPending
  if (commitTimer) clearTimeout(commitTimer)
  commitTimer = setTimeout(() => {
    commitTimer = null
    commitPending = 0
    const label = pending > 1 ? `${message} (+${pending - 1} more)` : message
    void ctx.git!.autoCommit(label).catch((err) => console.error('auto-commit failed:', err))
  }, COMMIT_SETTLE_MS)
}

const ABSORB_DRAIN_BATCH = 20

export async function drainAbsorbQueue(ctx: VaultContext): Promise<void> {
  if (isLibrarianBusy()) return
  if (ctx.engines.length === 0) return
  draining = true
  stopRequested = false
  try {
    for (;;) {
      if (initialFilingWaiters > 0) return
      const state = await loadAbsorbState(ctx.paths)
      if (state.pending.length === 0) {
        broadcast({ type: 'import:progress', done: state.total, total: state.total })
        return
      }
      broadcast({ type: 'sweep:start' })
      const finalBatch = state.pending.length <= ABSORB_DRAIN_BATCH
      const jobsRun: string[] = []
      const runEngine = ctx.engines[0]
      const report = await sweep(ctx.paths, ctx.engines, {
        ...LIBRARIAN_RUN_OPTS,
        views: await viewLines(),
        onJobStart: (job, index, total) => {
          jobsRun.push(job)
          broadcast({ type: 'sweep:job', job, index, total })
        },
        shouldStop: () => stopRequested,
        skipBrief: !finalBatch,
      })
      lastFailures = report.failed
      noteRunOutcome(ctx, report, runEngine)
      void autoCommit(ctx, 'librarian: absorb-drain sweep')
      broadcast({ type: 'sweep:done', report: toReport(report) })
      broadcast({ type: 'vault:changed' })
      const fresh = await loadAbsorbState(ctx.paths)
      broadcast({ type: 'import:progress', done: fresh.total - fresh.pending.length, total: fresh.total })
      if (report.deferred > 0) return
      if (report.executed === 0 && report.failed.length > 0) return
    }
  } catch (err) {
    broadcast({ type: 'sweep:error', message: err instanceof Error ? err.message : String(err) })
  } finally {
    draining = false
    scheduleAutoTidy(ctx)
  }
}

async function readHead(path: string): Promise<string> {
  const handle = await open(path, 'r')
  try {
    const buf = Buffer.alloc(512)
    const { bytesRead } = await handle.read(buf, 0, 512, 0)
    return buf.subarray(0, bytesRead).toString('utf8').replace(/�/g, '').slice(0, 120)
  } finally {
    await handle.close()
  }
}

async function pendingWork(ctx: VaultContext): Promise<{ inbox: number; notes: number; filing: boolean }> {
  let inbox = 0
  try {
    inbox = (await readdir(ctx.paths.inbox)).filter((f) => !f.startsWith('.')).length
  } catch {
  }
  const [state, absorb] = await Promise.all([loadState(ctx.paths), loadAbsorbState(ctx.paths)])
  const queued = new Set(absorb.pending)
  let notes = 0
  for (const note of ctx.store.getAll()) {
    if (queued.has(note.front.id) || !state.last_sweep || note.front.updated > state.last_sweep) notes++
  }
  return { inbox, notes, filing: pipelineRunning }
}

let autoTidyTimer: NodeJS.Timeout | null = null
const AUTO_TIDY_SETTLE_MS = 90_000
const AUTO_TIDY_RETRY_MS = 10 * 60_000

const AUTO_TIDY_IDLE_MS = 10 * 60_000
const AUTO_TIDY_IDLE_MAX_MS = 60 * 60_000
const AUTO_TIDY_QUOTA_MS = 15 * 60_000
let idleBackoff = AUTO_TIDY_IDLE_MS

function resetAutoTidyBackoff(): void {
  idleBackoff = AUTO_TIDY_IDLE_MS
}

export function scheduleAutoTidy(ctx: VaultContext, delayMs = AUTO_TIDY_SETTLE_MS): void {
  if (process.env['ENGRAM_NO_AUTOTIDY'] === '1') return
  if (delayMs === AUTO_TIDY_SETTLE_MS) resetAutoTidyBackoff()
  if (autoTidyTimer) clearTimeout(autoTidyTimer)
  autoTidyTimer = setTimeout(() => void autoTidy(ctx), delayMs)
}

async function autoTidy(ctx: VaultContext): Promise<void> {
  autoTidyTimer = null
  if (ctx.engines.length === 0) {
    scheduleAutoTidy(ctx, AUTO_TIDY_RETRY_MS)
    return
  }
  const cooling = engineBackoff.blockedMs()
  if (cooling > 0) {
    scheduleAutoTidy(ctx, Math.max(cooling, AUTO_TIDY_RETRY_MS))
    return
  }
  const pending = await pendingWork(ctx)
  if (isLibrarianBusy() || stopRequested) {
    scheduleAutoTidy(ctx, AUTO_TIDY_RETRY_MS)
    return
  }
  const unlinked = ctx.store
    .getAll()
    .filter((n) => n.front.status === 'current' && n.front.type !== 'hub' && n.front.derived_from.length === 0).length
  if (pending.inbox + pending.notes === 0 && unlinked === 0) {
    scheduleAutoTidy(ctx, idleBackoff)
    idleBackoff = Math.min(idleBackoff * 2, AUTO_TIDY_IDLE_MAX_MS)
    return
  }

  manualSweepInFlight = true
  broadcast({ type: 'sweep:start' })
  try {
    const jobsRun: string[] = []
    const runEngine = ctx.engines[0]
    const report = await sweep(ctx.paths, ctx.engines, {
      ...LIBRARIAN_RUN_OPTS,
      views: await viewLines(),
      onJobStart: (job, index, total) => {
        jobsRun.push(job)
        broadcast({ type: 'sweep:job', job, index, total })
      },
      shouldStop: () => stopRequested,
    })
    lastFailures = report.failed
    noteRunOutcome(ctx, report, runEngine)
    void autoCommit(ctx, 'librarian: auto-tidy')
    void syncSessionContext(ctx)
    broadcast({ type: 'sweep:done', report: toReport(report) })
    broadcast({ type: 'vault:changed' })
    if (report.haltReason === 'quota') scheduleAutoTidy(ctx, AUTO_TIDY_QUOTA_MS)
    else if (report.executed > 0) {
      resetAutoTidyBackoff()
      scheduleAutoTidy(ctx, AUTO_TIDY_SETTLE_MS)
    } else {
      scheduleAutoTidy(ctx, idleBackoff)
      idleBackoff = Math.min(idleBackoff * 2, AUTO_TIDY_IDLE_MAX_MS)
    }
  } catch (err) {
    broadcast({ type: 'sweep:error', message: err instanceof Error ? err.message : String(err) })
    scheduleAutoTidy(ctx, AUTO_TIDY_RETRY_MS)
  } finally {
    manualSweepInFlight = false
    stopRequested = false
  }
}


const routineLanes = new Map<string, AbortController>()
const routineWaiting = new Set<string>()
const runningRoutineIds = new Set<string>()
let manualRoutineClaimed = false
const routineWallWaiters = new Map<string, (verdict: 'resolved' | 'skip') => void>()
const routineSubmitWaiters = new Map<string, (verdict: 'approve' | 'always' | 'cancel') => void>()
const pressAskWaiters = new Map<string, (verdict: 'approve' | 'always' | 'cancel') => void>()

function askBeforePress(channel: string, approvals: ReturnType<typeof approvalsStore>, note: (detail: string) => void) {
  return async (what: { words: string; url: string }): Promise<'approve' | 'always' | 'cancel'> => {
    const host = hostOf(what.url)
    const action: GatedAction | null = host ? { routineId: 'bot', kind: 'submit', host, fieldLabels: [what.words] } : null
    if (action && ruleCovers(await approvals.list(), action)) {
      flog('bot', `pressing "${what.words}" under a standing approval on ${host}`)
      note(`"${what.words}" on ${host}: under a standing approval`)
      return 'approve'
    }
    const keepOpen = holdAgentBrowser()
    return new Promise((resolve) => {
      pressAskWaiters.set(channel, (verdict) => {
        pressAskWaiters.delete(channel)
        keepOpen()
        if (verdict === 'always' && action) void approvals.add(ruleFor(action))
        note(`"${what.words}" on ${host ?? 'this page'}: ${verdict}`)
        resolve(verdict)
      })
      broadcast({ type: 'press:ask', channel, words: what.words, host })
    })
  }
}

const chatAborts = new Set<{ controller: AbortController; channel: string; ended: Promise<void> }>()

export function abortAllChat(channel?: string): void {
  dropFollowUps(channel)
  for (const [lane, answer] of pressAskWaiters) {
    if (channel === undefined || channel === lane) answer('cancel')
  }
  if (channel) stopDesktopForLane(channel)
  else stopDesktopControl('All chat work was stopped.')
  for (const [lane, claim] of routineLanes) {
    if (channel === undefined || channel === lane) claim.abort()
  }
  for (const entry of chatAborts) {
    if (channel !== undefined && entry.channel !== channel) continue
    entry.controller.abort()
  }
}

let onEnginesChanged: (() => Promise<void>) | null = null
let onFilingProbe: ((states: EngineStatusDto[]) => Promise<void>) | null = null

export function greetNew(ctx: VaultContext, ids: readonly string[], after: Promise<unknown> = Promise.resolve()): void {
  void after.then(async () => {
    const engine = await chatEngine(ctx.engines)
    const person = (await loadSettings()).personName?.trim()
    if (engine) await Promise.all(ids.map(id => greet({ paths: ctx.paths, engine }, id, async row => {
      const said = newTurnId()
      await appendBotTurn(ctx.paths, id, { role: 'assistant', text: row.text, at: new Date().toISOString(), ...(row.options ? { options: row.options } : {}), id: said })
      broadcast({ type: 'chat:done', channel: botChannel(id), text: row.text, id: said, ...(row.options ? { options: row.options } : {}) })
      broadcast({ type: 'bots:changed' })
    }, person)))
  }).catch(error => flog('greeting', error))
}

export function registerIpc(ctx: VaultContext): Voice {
  const meaning = { full: semanticQuery, live: semanticQueryIfLive }
  setDesktopEngineResolver(async () => chatEngine(ctx.engines))
  onEnginesChanged = async () => {
    await revalidateEngines(ctx)
  }
  onFilingProbe = states => synchronizeFilingProbe(ctx, states)
  scheduleAutoTidy(ctx, 120_000)
  registerPermissionCardIpc()
  const { paths } = ctx
  const requestReceived = new WeakMap<ChatRequestDto, string>()
  const recordedRequests = new WeakSet<ChatRequestDto>()
  const outageRetried = new WeakSet<ChatRequestDto>()
  const turnOutcomes = new Map<string, TurnOutcome>()
  const lastTurns = new Map<string, { message: string; steps: TurnStep[]; keepGoal?: string; execution?: NonNullable<Routine['task']>['execution']; scripts?: TurnScript[] }>()

  const stopLane = stopper(paths, {
    ends: channel => [...chatAborts].filter(entry => channel === undefined || entry.channel === channel).map(entry => entry.ended),
    goal: channel => turnGoals.get(channel),
    abort: abortAllChat,
    channels: () => [...chatAborts].map(entry => entry.channel),
    halt: channel => tasks.stopChannel(channel),
  })
  const stopChat = async (channel?: string): Promise<void> => {
    await stopLane(channel)
    voice.stopped(channel)
  }
  const busy = (channel: string): boolean => answering.has(channel) || tasks.activeChannels().includes(channel) || tasks.inRoom(roomOfChannel(channel) ?? '').length > 0
  ipcMain.handle('chat:abort', (_e, channel?: string) => stopChat(channel))
  ipcMain.handle('queue:list', async (_e, room: unknown) => {
    const waiting = typeof room === 'string' && await isOwnRoom(paths, room) ? await openItems(paths, room) : []
    return waiting.filter(item => item.kind === 'user' && item.state === 'queued').map(item => item.id)
  })
  ipcMain.handle('chat:active', (): string[] => [...new Set([...answering, ...tasks.activeChannels()])])
  setDesktopLaneWorking(lane => answering.has(lane) || tasks.activeChannels().includes(lane))
  const say = registerAsideIpc({
    paths,
    busy,
    reading: readingFollowUps,
    running: channel => tasks.running(channel),
    accept: (request, aside) => tasks.accept(request, 'user', { aside }),
    read: (botId, id) => tasks.read(botId, id),
    talk: (channel, text, attachments, re) => talk(roomOfChannel(channel) ?? '', text, attachments, undefined, re),
    followUp,
    stop: stopChat,
  })

  const visitedOrigins = new Set<string>()
  const browserOrigins = new Set<string>()
  ipcMain.handle('bots:roster', async (_e, room: unknown) => typeof room === 'string' ? mentionRoster(await loadBots(paths), room).map(bot => bot.id) : [])
  ipcMain.handle('bots:list', async () => {
    const bots = await loadBots(paths)
    await rememberSelections(['filing', ...bots.map(bot => botChannel(bot.id))])
    visitedOrigins.clear()
    for (const bot of bots) for (const site of bot.webSites ?? []) visitedOrigins.add(site.origin)
    return botPreviews(paths, bots)
  })
  ipcMain.handle('site:icon', async (_event, origin: unknown, shortcut: unknown) => {
    if (typeof origin !== 'string' || origin.length > 2048) return null
    if (shortcut !== true && !visitedOrigins.has(origin) && !browserOrigins.has(origin)) return null
    return siteIcon(origin)
  })
  ipcMain.handle('bots:create', async (_e, input: Parameters<typeof createBot>[1]) => {
    const bot = await createBot(paths, { name: input.name, purpose: input.purpose, ...(Object.hasOwn(input, 'character') ? { character: input.character } : {}) })
    await rememberSelections([botChannel(bot.id)])
    broadcast({ type: 'bots:changed' })
    greetNew(ctx, [bot.id])
    return bot
  })
  ipcMain.handle('bots:transcript', (_e, id: string) => readBotTranscript(paths, id))
  ipcMain.handle('bots:transcriptPage', (_e, id: unknown, before: unknown, limit: unknown) => readBotTranscriptPage(paths, id, before, limit))
  ipcMain.handle('bots:update', (_e, id: unknown, patch: unknown) => botUpdate(paths, id, patch, () => broadcast({ type: 'bots:changed' })))
  const ROUTINE_MIN_FREE = 1.5e9
  const KNOWN_SHOWN = 12

  const approvals = approvalsStore(app.getPath('userData'))
  const settingsChat = preferencesChat(ctx, approvals)
  const connectors = connectorClient({ secrets: connectorSecrets(paths), openBrowser: async url => { if (new URL(url).protocol !== 'https:') throw new Error('Only https sign-in pages are opened.'); await shell.openExternal(url) } })
  const seen = storedSeen(join(app.getPath('userData'), 'rooms-seen.json'))
  const look = (room: string): Promise<boolean> => lookAt(paths, seen, room)
  seeLanded(paths, seen, room => broadcast({ type: 'room:changed', room }))
  let person = ''
  void loadSettings().then(settings => { person = settings.personName?.trim() ?? '' })
  onSettingsSaved(settings => { person = settings.personName?.trim() ?? '' })
  const friends = friendDesk({ paths, secrets: connectorSecrets(paths, 'friend-key.json'), transport: friendWindowTransport, avatar: repainted, loopback: friendLoopback(), get person() { return person }, answer: {
    engine: async () => { const engine = await chatEngine(ctx.engines); return engine ? { engine, guided: !engine.runTools && engine.id !== 'claude' && engine.id !== 'codex' } : undefined },
    owner: (bot, friend, card, signal) => tasks.lend(friendRoom(friend.id), bot, friend.name, { words: card.asked, url: ownerCard(friend.owner || friend.name, card.item === undefined ? { says: card.says } : { item: card.item }) }, OWNER_MS, signal),
    left: room => closeRoom(room),
    room: room => broadcast({ type: 'room:changed', room }),
  }, image: appImage, files: { save: async (name, bytes) => (await saveChatAttachment(paths, name, bytes)).id, text: (id, signal) => chatAttachmentText(paths, id, signal), bytes: id => readAttachment(paths, id) }, standing: friendStanding(approvals), landed: entry => void team.landed(entry).catch(error => flog('friends', error)), changed: added => broadcast({ type: 'room:changed', room: '', ...added ? { added } : {} }) })
  tapBroadcast(event => { if (event.type === 'bots:changed') void friends.sync().catch(error => flog('friends', error)) })
  powerMonitor.on('resume', () => friends.wake())
  tapBroadcast(holdWaiting)
  watchDeskHud(paths)
  hearArrivals(roomNames(paths, () => friends.rooms()))
  let gates = 0
  tapBroadcast(event => { if ((event.type === 'press:ask' || event.type === 'routine:submit') && event.channel) arrived({ room: botOfPlace(event.channel) ?? '', key: `gate:${++gates}`, body: event.type === 'press:ask' ? event.words : event.name, waits: true }) })
  app.once('before-quit', () => void friends.close().catch(error => flog('friends', error)))
  const waitingNow = () => stillWaiting(one => one.type === 'press:ask' ? pressAskWaiters.has(one.channel)
    : one.type === 'routine:wall' ? routineWallWaiters.has(one.routineId)
    : one.type === 'routine:submit' ? routineSubmitWaiters.has(one.routineId)
    : runningRoutineIds.has(one.routineId))
  ipcMain.handle('events:waiting', event => {
    for (const waiting of waitingNow()) event.sender.send('engram:event', waiting)
  })
  onRoomFocus(room => { void warmLead(room); void look(room).then(() => broadcast({ type: 'room:changed', room })) })
  onRoomWindows(rooms => broadcast({ type: 'room:window', rooms }))
  hearLink = async link => {
    const primary = (await loadBots(paths)).find(bot => bot.primary)
    if (primary) await tasks.chat({ engineId: '', botId: primary.id, message: link, history: (await readBotTranscript(paths, primary.id, 40)).filter(turn => !turn.card).map(turn => ({ role: turn.role, text: turn.text })) })
  }
  for (const link of heardLinks.splice(0)) void hearLink(link).catch(error => flog('friends', error))
  const anyRoom = async (room: unknown): Promise<string | undefined> => typeof room === 'string' && (isRoom(room) ? (await friends.rooms()).some(row => row.room === room) : await isOwnRoom(paths, room)) ? room : undefined
  ipcMain.handle('rooms:list', async () => showUnread(await readList(paths, await friends.circle(), await friends.rooms(), [...new Set([...[...new Set([...answering, ...tasks.activeChannels()])].flatMap(lane => { const at = roomOfChannel(lane); return at ? [at] : [] }), ...livePartRooms(await listTasks(paths))])], seen, room => visibleGates(botChannel(room), waitingNow(), permissionCardShown(botChannel(room))), room => tasks.inRoom(room), takenLanes())))
  ipcMain.handle('rooms:retry', async (_e, job: unknown, part: unknown) => typeof job === 'string' && typeof part === 'string' ? team.retry(job, part) : { ok: false, reason: 'not-failed' })
  ipcMain.handle('rooms:jobs', async (_e, room: unknown) => typeof room === 'string' ? roomJobs(await listTasks(paths), room, { outbox: await readOutbox(paths), friends: (await readFriends(paths)).friends }) : { jobs: [] })
  ipcMain.handle('rooms:create', async (_e, members: unknown): Promise<string | null> => {
    if (!Array.isArray(members) || !members.every(id => typeof id === 'string')) return null
    const made = await changeRooms(paths, (rooms, bots) => { const room = newRoom(members as string[], bots); rooms.push(room); return room })
    if (!made.ok) return null
    broadcast({ type: 'room:changed', room: made.value.id })
    return made.value.id
  })
  ipcMain.handle('rooms:line', async (_e, room: unknown): Promise<RoomLineDto> => {
    if (typeof room !== 'string' || !await isOwnRoom(paths, room)) return { next: [], away: [] }
    const waiting = (await openItems(paths)).filter(item => item.room === room && item.state === 'queued').sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    return { next: waiting.map(item => item.botId), away: waiting.filter(item => { const now = tasks.doing(item.botId); return !!now && now.room !== room }).map(item => item.botId) }
  })
  ipcMain.handle('rooms:open', async (_e, room: unknown) => { const open = await anyRoom(room); if (open) await openRoom(open) })
  ipcMain.handle('rooms:windows', () => roomWindows())
  ipcMain.handle('rooms:show', async (_e, room: unknown) => { const open = await anyRoom(room); return room === null ? showInMain(null) : !!open && showInMain(open) })
  const sheetCode = (link: unknown, expires: unknown, reason: unknown): FriendSheetDto => typeof link === 'string' && typeof expires === 'string' ? { code: shownCode(link), link, expires, qr: `data:image/png;base64,${qrImage(link, appImage).toString('base64')}` } : { refused: INVITE_REASONS.find(one => one === reason) ?? 'unreachable' }
  const failed = (error: unknown): Record<string, unknown> => { flog('friends', error); return {} }
  ipcMain.handle('friends:invite', async (): Promise<FriendSheetDto> => {
    const made = await friends.invite().catch(failed)
    return sheetCode(made['link'], made['expires'], made['reason'])
  })
  ipcMain.handle('person:known', () => shownFacts(paths, PERSON_MEMORY, KNOWN_SHOWN))
  ipcMain.handle('bots:profile', (_e, id: unknown) => typeof id === 'string' ? botProfile(paths, id) : null)
  ipcMain.handle('friends:poke', async (_e, room: unknown) => typeof room === 'string' && isRoom(room) ? friends.poke(room) : 'offline')
  ipcMain.handle('friends:accept', async (_e, text: unknown): Promise<FriendSheetDto | null> => {
    if (typeof text !== 'string') return { refused: 'not_invite' }
    const done = await friends.accept(text).catch(failed)
    return done['friend'] ? null : sheetCode(done['reply'], done['expires'], done['reason'])
  })
  ipcMain.handle('friends:shared', async (_e, room: unknown): Promise<SharedView> => {
    const row = typeof room === 'string' ? (await friends.rooms()).find(one => one.room === room) : undefined, book = (await readFriends(paths)).friends
    return sharedView(paths, book, row && book.find(one => one.id === row.friend))
  })
  ipcMain.handle('rooms:send', async (_e, room: unknown, text: unknown, attachments: unknown) => {
    const files = Array.isArray(attachments) && attachments.every(one => typeof one === 'string') ? attachments as string[] : []
    if (typeof room !== 'string' || typeof text !== 'string' || (!text.trim() && !files.length) || text.length > MESSAGE_CHARS) return false
    return friends.send(room, text, files).catch(error => { flog('friends', error); return false })
  })
  registerArtifactIpc(ctx.paths)
  registerChatAttachmentIpc(ctx.paths)

  async function beginRoutine(
    id: string,
    opts: RoutineStartOptions = {},
    parent?: AbortSignal,
  ): Promise<RoutineRunReply & { done?: Promise<RoutineRunResult> }> {
    parent?.throwIfAborted()
    const lane = opts.lane ?? DEFAULT_LANE
    if (manualRoutineClaimed && !opts.manual) return { ok: false, error: 'A routine is already running.' }
    if (routineLanes.has(lane) || runningRoutineIds.has(id)) return { ok: false, error: 'A routine is already running.' }
    const claim = new AbortController()
    const abort = () => claim.abort(parent?.reason)
    parent?.addEventListener('abort', abort, { once: true })
    routineLanes.set(lane, claim)
    runningRoutineIds.add(id)
    const release = (): void => {
      parent?.removeEventListener('abort', abort)
      routineWaiting.delete(lane)
      routineLanes.delete(lane)
      runningRoutineIds.delete(id)
    }
    if (!agentBrowserAvailable()) {
      release()
      return { ok: false, error: 'No Chrome-family browser found — install Google Chrome to run routines.' }
    }
    const free = availableMemory()
    if (free < ROUTINE_MIN_FREE) {
      release()
      return {
        ok: false,
        error: `Not enough free memory for a routine right now (${(free / 1e9).toFixed(1)}GB free, needs ~${Math.ceil(ROUTINE_MIN_FREE / 1e9)}GB) — close some apps and try again.`,
      }
    }
    const saved = (await listRoutines(paths).catch((error: unknown) => { release(); throw error })).find((r) => r.id === id)
    if (!saved) {
      release()
      return { ok: false, error: 'That routine no longer exists.' }
    }
    const blocked = opts.force === true ? null : routineBlock(saved, new Date())
    if (blocked) {
      release()
      return { ok: false, blocked }
    }
    const routine = opts.slots ? { ...saved, steps: fillSlots(saved.steps, opts.slots) } : saved
    const signal = claim.signal
    const channel = lane === DEFAULT_LANE ? {} : { channel: lane }
    let finished: Extract<EngramEvent, { type: 'routine:logged' }> | null = null
    const done = workOnLane(lane, () => runRoutine(paths, routineDriver(lane), routine, {
      signal,
      force: opts.force === true,
      onStep: (index, total, label) => {
        broadcast({ type: 'routine:step', routineId: routine.id, ...channel, index, total, label })
        if (channel.channel) broadcast({ type: 'bot:step', channel: lane, line: `${index + 1}/${total}: ${label}` })
      },
      onWall: (wall) =>
        new Promise((resolve) => {
          if (signal.aborted) { resolve('skip'); return }
          routineWaiting.add(lane)
          const keepOpen = holdAgentBrowser()
          const abort = () => routineWallWaiters.get(routine.id)?.('skip')
          signal.addEventListener('abort', abort, { once: true })
          routineWallWaiters.set(routine.id, (verdict) => {
            routineWaiting.delete(lane)
            routineWallWaiters.delete(routine.id)
            signal.removeEventListener('abort', abort)
            keepOpen()
            resolve(verdict)
          })
          broadcast({ type: 'routine:wall', routineId: routine.id, ...channel, wall: wall.wall })
        }),
      onSubmit: async (preview) => {
        const host = hostOf(preview.url)
        const action: GatedAction | null = host
          ? { routineId: preview.routineId, kind: 'submit', host, fieldLabels: preview.filled.map((f) => f.label) }
          : null
        if (action && ruleCovers(await approvals.list(), action)) {
          flog('routine', `posting under a standing approval on ${host}`)
          broadcast({ type: 'routine:passed', routineId: routine.id, host: host! })
          return 'approve'
        }
        return new Promise((resolve) => {
          if (signal.aborted) { resolve('cancel'); return }
          routineWaiting.add(lane)
          const keepOpen = holdAgentBrowser()
          const abort = () => routineSubmitWaiters.get(routine.id)?.('cancel')
          signal.addEventListener('abort', abort, { once: true })
          routineSubmitWaiters.set(routine.id, (verdict) => {
            routineWaiting.delete(lane)
            routineSubmitWaiters.delete(routine.id)
            signal.removeEventListener('abort', abort)
            keepOpen()
            if (verdict === 'always' && action) void approvals.add(ruleFor(action))
            resolve(verdict)
          })
          broadcast({
            type: 'routine:submit',
            routineId: routine.id,
            ...channel,
            name: preview.routine,
            filled: preview.filled,
            host,
            canRemember: action !== null,
          })
        })
      },
    }))
      .catch((err) => {
        flog('routine', err)
        return { ok: false, readings: [], error: err instanceof Error ? err.message : String(err) } as RoutineRunResult
      })
      .then((result) => {
        if (result.cardId) broadcast({ type: 'vault:changed' })
        finished = {
          type: 'routine:logged',
          routineId: routine.id,
          ...channel,
          name: routine.name,
          outcome: result.ok ? 'done' : signal.aborted || result.blocked ? 'aborted' : 'failed',
          ...(result.cardId ? { cardId: result.cardId } : {}),
          ...(result.error ? { error: result.error } : {}),
        }
        release()
        routineWallWaiters.delete(routine.id)
        routineSubmitWaiters.delete(routine.id)
        if (finished) broadcast(finished)
        armIdleClose()
        return result
      })
    return { ok: true, done }
  }

  ipcMain.handle(
    'routines:run',
    async (_e, id: string, force?: boolean, slots?: Record<string, string>): Promise<RoutineRunReply> => {
      return startRoutineChat(paths, id, { force: force === true, ...(slots ? { slots } : {}) }, {
        begin: beginRoutine,
        recover: async (botId, message, context, routine) => {
          if (routine?.task?.execution) {
            const execution = routine.task.execution
            await updateSettings(settings => ({ ...settings, aiSelections: { ...settings.aiSelections, [botChannel(botId)]: execution } }))
          }
          if (!await chatEngine(ctx.engines)) return false
          await sendChat({ engineId: '', botId, channel: botChannel(botId), message, history: [] }, context, routine)
          return true
        },
        broadcast,
        active: (channel, running) => { if (running) answering.add(channel); else answering.delete(channel) },
        claim: () => {
          if (manualRoutineClaimed || routineLanes.size > 0) return null
          manualRoutineClaimed = true
          return () => { manualRoutineClaimed = false }
        },
      })
    },
  )

  const ROUTINE_READING_CAP = 1_200

  async function runProcedureForBot(id: string, slots: Record<string, string>, again: boolean, lane: string, signal?: AbortSignal): Promise<string> {
    const instruction = (await listRoutines(paths)).find(routine => routine.id === id)
    if (instruction?.task) {
      const blocked = again ? null : routineBlock(instruction)
      return blocked ? 'Check the previous run and ask the person before running this task again.' : routineTaskPrompt(instruction)
    }
    const started = await beginRoutine(id, { slots, force: again, lane }, signal)
    if (started.blocked === 'already-ran-today')
      return 'that procedure already ran today and it posts to a page — ask the person whether to run it again; once they say yes, call run_procedure once more with "again": true'
    if (started.blocked === 'unfinished-write')
      return 'the last run of that procedure stopped mid-submit — ask the person to check the site before retrying'
    if (!started.ok || !started.done) return started.error ?? 'the procedure could not start'
    const result = await started.done
    const read = result.readings
      .map((one) => `${one.title || one.url}:\n${one.text.slice(0, ROUTINE_READING_CAP)}`)
      .join('\n\n')
    if (result.ok)
      return [
        `the procedure "${id}" finished${result.cardId ? ' — what it read is waiting in review' : ''}`,
        ...(read ? ['', read] : []),
      ].join('\n')
    const saved = (await listRoutines(paths)).find(routine => routine.id === id)
    const recovery = saved ? routineRecovery(saved, result, slots) : null
    return recovery ?? [`the procedure stopped: ${result.error ?? 'unknown reason'}`, ...(read ? ['', read] : [])].join('\n')
  }

  startAgentView()
  watchOpenLanes(lanes => { broadcast({ type: 'agent:lanes', lanes }); for (const lane of takenLanes()) if (!lanes.includes(lane)) handBack(lane) })
  registerBrowserTabs()
  ipcMain.handle('agent:watch', (_e, on: boolean) => watchAgentView(on === true))
  ipcMain.handle('agent:input', (_e, input: AgentInputDto, lane: string) => agentViewInput(input, lane))
  ipcMain.handle('agent:go', async (_e, url: string, lane?: string) => {
    await agentViewGo(String(url ?? '').trim().slice(0, 2048), lane)
    const opened = lane ? laneState(lane).url : agentViewState().url
    if (opened && lane === 'browser') {
      try { browserOrigins.add(new URL(opened).origin) } catch {}
      if (browserOrigins.size > 100) browserOrigins.delete(browserOrigins.values().next().value!)
    }
    const siteBot = lane ? botOfPlace(lane) : undefined
    if (opened && siteBot) {
      await recordBotSites(paths, siteBot, [opened]).catch(error => flog('site-history', error))
      try { visitedOrigins.add(new URL(opened).origin) } catch {}
      broadcast({ type: 'bots:changed' })
    }
  })
  ipcMain.handle('agent:refresh', () => refreshAgentView())
  ipcMain.handle('agent:history', (_e, lane: string) => browserHistory(String(lane)))
  ipcMain.handle('agent:navigate', (_e, lane: string, direction: string) => browserNavigate(String(lane), String(direction)))
  ipcMain.handle('agent:resize', (_e, lane: string, width: number, height: number) => browserResize(String(lane), width, height))
  ipcMain.handle('agent:tab', (_e, lane: string, id: string) => selectTab(String(lane), String(id)))
  ipcMain.handle('agent:state', () => { const state = agentViewState(); return state.lane ? { ...state, tabs: laneTabs(state.lane) } : state })

  ipcMain.handle('press:askDone', (_e, channel: string, verdict: 'approve' | 'always' | 'cancel') => {
    pressAskWaiters.get(String(channel))?.(verdict === 'approve' || verdict === 'always' ? verdict : 'cancel')
  })
  ipcMain.handle('agent:lane', (_e, lane: string) => lookAtLane(String(lane)))
  ipcMain.handle('agent:lanes', () => openLanes())
  ipcMain.handle('agent:taken', () => takenLanes())
  ipcMain.handle('agent:hold', (_e, lane: string, on: boolean) => { if (on === true) takeOver(String(lane)); else handBack(String(lane)) })

  ipcMain.handle('routines:submitDone', (_e, routineId: string, verdict: 'approve' | 'always' | 'cancel') => {
    routineSubmitWaiters.get(String(routineId))?.(verdict === 'approve' || verdict === 'always' ? verdict : 'cancel')
  })
  const standing: Parameters<typeof startStanding>[0] = {
    paths,
    runRoutine: async (id) => {
      const reply = await beginRoutine(id)
      return { ok: reply.ok, ...((reply as { blocked?: boolean }).blocked ? { blocked: true } : {}) }
    },
    runPrompt: async ({ id, room, name, goal, context }) => {
      const channel = botChannel(room)
      const history = (await readBotTranscript(paths, room)).filter(turn => !turn.progress && !turn.error && !turn.sent && !turn.card && !turn.inbox).map(turn => ({ role: turn.role, text: turn.text, at: turn.at, attachments: turn.attachments }))
      const accepted = await tasks.accept({ engineId: '', botId: room, channel, message: goal, history, scheduled: true, ...(context ? { context } : {}) }, 'scheduled', { id: `scheduled:${id}` })
      if (!accepted.id) return { ok: false }
      let begun = ''
      const noticed = accepted.started.then(async () => {
        begun = new Date().toISOString()
        const item = await addNotice(paths, { kind: 'scheduled', title: name, text: goal, botId: room, running: true })
        broadcast({ type: 'bots:changed' })
        broadcast({ type: 'notices:changed' })
        return item
      })
      const chat = noticed.then(() => accepted.done).then(() => jobEnd(), error => { flog('standing', error); return 'failed' as const })
      void chat.finally(async () => {
        const item = await noticed
        const last = (await readBotTranscript(paths, room).catch(() => [])).filter(turn => turn.role === 'assistant' && (turn.at ?? '') >= begun).at(-1)
        const said = last ? withFiles(last.text, last.files) : ''
        await (said.trim() ? updateNotice(paths, item.id, { running: false, read: false, began: item.at, at: new Date().toISOString(), text: noticeText(said) }) : changeNotices(paths, items => items.filter(one => one.id !== item.id))).catch(error => flog('standing', error))
        broadcast({ type: 'notices:changed' })
      }).catch(error => flog('standing', error))
      const jobEnd = async (): Promise<'done' | 'failed' | 'stopped'> => {
        for (;;) {
          const job = (await listTasks(paths)).filter(one => one.botId === room && one.scheduled && one.createdAt >= begun).sort((x, y) => x.createdAt.localeCompare(y.createdAt))[0]
          if (!job) return 'failed'
          if (job.state === 'done' || job.state === 'failed' || job.state === 'stopped') return job.state
          await new Promise(done => setTimeout(done, 1_000))
        }
      }
      return { ok: true, ...(accepted.queued ? { started: accepted.started } : {}), ended: chat.then(state => ({ state })) }
    },
    peek: watch => peekWatch(paths, watch),
    log: error => flog('standing', error),
  }
  startStanding(standing, !app.isPackaged && process.env['ENGRAM_ENGINE'] === 'mock' && process.env['ENGRAM_USERDATA'] && process.env['ENGRAM_TEST_FAST_SCHEDULE'] === '1' ? 100 : undefined)

  awayReady(vaultIo(paths), () => broadcast({ type: 'notices:changed' }))
  let closing = false
  app.once('before-quit', () => { closing = true })
  const { talk, heardBy } = roomTalk({ paths, accept: (request, kind, options) => tasks.accept(request, kind, options), speaking: room => tasks.floor.speaking(room), broadcast, busy: botId => !!tasks.doing(botId), stop: room => stopChat(botChannel(room)) })
  onPartStep(() => broadcast({ type: 'tasks:changed' }))
  const takeOutcome = (channel: string) => { const outcome = turnOutcomes.get(channel); turnOutcomes.delete(channel); return outcome }; const team = teamRunner({ paths, person: () => person, askFor: (c, f, w) => tasks.askFor(c, f, w), partCards: job => tasks.partCards(job), closeSession: closeEngineSession, endLane: lane => { void resetLaneView(lane); endDesktopTurn(lane); endQuietTurn(lane); jobEnded(lane); releaseDesktop(lane) }, step: (channel, line) => broadcast({ type: 'bot:step', channel, line }), changed: () => broadcast({ type: 'tasks:changed' }), stop: channel => stopChat(channel), peer: entry => friends.queue(entry), sendPeer: async send => { const sent = await sendPeer(paths, send); if (sent.ok && !sent.existing) { broadcast({ type: 'inbox:changed', botId: send.to.id }); if (!send.note) tasks.wake(send.to.id) } return sent }, peers: { reads: (job, part) => tasks.peers.reads(job, part), brief: (job, part, line) => tasks.peers.brief(job, part, line), note: (job, part, line) => tasks.peers.note(job, part, line), drop: (job, parts) => tasks.peers.drop(job, parts) }, pageDown, closing: () => closing })
  const tasks = taskRunner({
    paths,
    closing: () => closing,
    pageDown,
    heardBy,
    hasFile: id => readAttachment(paths, id).then(() => true, () => false),
    send: (request, turn) => { takeOutcome(request.channel ?? ''); return sendChat(request, undefined, undefined, turn) },
    outcome: takeOutcome,
    abort: (channel) => { abortAllChat(channel); void team.stop(channel).catch(error => flog('team', error)) },
    stop: async (channel, said) => {
      if (!busy(channel) && !(await liveJobs(paths)).some(task => workChannel(task) === channel)) return false
      await appendBotTurn(paths, roomOfChannel(channel) ?? '', { role: 'user', text: said, at: new Date().toISOString() })
      await stopChat(channel)
      return true
    },
    broadcast,
    remember: async (text) => { await writeCapture(paths.inbox, text); runPipelineSoon(ctx, 'librarian: task result') },
    reviewRules: () => approvals.reviewRules(),
    deliver: async (channel, text, asked, key, files, allowed, resend, room, replace) => {
      const body = finishProgress(channel, text)
      const botId = placeOf(channel)?.botId ?? '', where = room?.id ?? botId
      const by = room && { id: botId, name: (await loadBots(paths)).find(bot => bot.id === botId)?.name.trim() ?? '' }
      const row: BotTurn = { role: 'assistant', text: body, work: progressWork(channel), at: shownAt(channel), ...(asked ? { asked: withoutSecrets(asked, asked) } : {}), ...(key ? { key } : {}), ...(files?.length ? { files: [...files] } : {}), ...(by ? { by, ...(room.turn ? { turn: room.turn } : {}) } : {}) }
      if (replace) untold(turnArrival(where, row))
      const put = await putTurn(paths, where, row, allowed, replace)
      if (put.replaced?.id && !roomFocused(where)) await unsee(seen, where, put.replaced.id)
      if (put.stored) broadcast({ type: 'chat:done', channel, text: body, ...(files?.length ? { files: [...files] } : {}), ...(resend ? { resend: true } : {}), ...(key ? { key } : {}), ...(by ? { by } : {}) })
      return put.stored || !replace && !!(key && await keptTurn(paths, where, key))
    },
    learn: (question, answer, goal) => learnFromAnswer(ctx, question, answer, goal),
    notify: (task) => { void team.settled(task).catch(error => flog('team', error)); arrived(taskArrival(task)) },
    meaning: meaningScores,
    peer: { state: (job, part, state) => team.peerState(job, part, state), back: (job, part, back) => team.peerBack(job, part, back), stop: async (channel, running, task) => { if (running) abortAllChat(channel); if (task) await team.stop(channel, task) } },
  })
  team.reportTo((channel, id) => void tasks.report(id, channel).catch(error => flog('tasks', error)))
  tasks.register()
  registerFirstSetupIpc(ctx)
  startWorkMap(ctx, () => scheduleAutoTidy(ctx, 0))
  const firstFiling = new AbortController()
  app.once('before-quit', () => firstFiling.abort())
  startFirstFiling(ctx, async (signal, run) => {
    initialFilingWaiters++
    let waiting = true
    try {
      while (pipelineRunning || draining || manualSweepInFlight || initialFilingWaiters > 1) await delay(250, undefined, { signal })
      signal.throwIfAborted()
      initialFilingWaiters--; waiting = false
      await runExclusiveFiling(ctx, run)
    } finally { if (waiting) initialFilingWaiters-- }
  }, firstFiling.signal, () => scheduleAutoTidy(ctx, 0))
  let warming: Promise<void> | null = null
  const warmAbort = new AbortController()
  let warmTimer: ReturnType<typeof setTimeout> | undefined
  const warmSpares = (): Promise<void> => warming ??= (async () => {
    if (warmAbort.signal.aborted || (process.env['ENGRAM_USERDATA'] && process.env['ENGRAM_SPARES'] !== '1') || process.env['ENGRAM_ENGINE'] === 'none' || process.env['ENGRAM_ENGINE'] === 'mock') return
    const settings = await loadSettings()
    if (settings.nativeTools === false) return
    for (const live of ctx.engines) {
      if (warmAbort.signal.aborted) break
      if ((live.id !== 'claude' && live.id !== 'codex') || !live.warm || isLimited(live.id, 'spare')) continue
      await live.warm({ workdir: engineCwd(paths), system: '', prompt: '', tools: [], maxCalls: 1, signal: warmAbort.signal }).catch(error => flog('spare', `${live.id} lead: ${error instanceof Error ? error.message : String(error)}`))
      if (live.spareReady?.()) continue
      const model = (live.id === 'claude' ? settings.claudeModel : settings.codexModel) ?? '', effort = live.id === 'claude' ? settings.claudeEffort : settings.codexEffort
      const engine = withModel(live, model, effort)
      const channel = `spare-${live.id}`
      const cwd = join(taskRoot(paths), `spare-${randomUUID()}`)
      try {
        const native = await botNativeTools({ paths, channel, home: homeFolders(), cwd, commands: commandSandbox(live.id), mode: 'auto', onStep: () => undefined, audit: () => undefined })
        const tools = await botToolSet({ channel, engine, settings, permission: 'auto', native, attachments: await readChatAttachments(paths, undefined, warmAbort.signal), earlierOutputs: [], recovery: null, guided: false, webOnly: false, audit: () => undefined })
        const shape = sessionShape({ engine, tools }, { native })
        if (!warmAbort.signal.aborted) await live.warm({ workdir: engineCwd(paths), system: shape.system, prompt: '', tools: shape.tools.map(tool => ({ ...tool, run: async () => 'not this turn' })), maxCalls: 1, native, model, signal: warmAbort.signal, ...(effort ? { effort } : {}) })
      } catch (error) { flog('spare', `${live.id}: ${error instanceof Error ? error.message : String(error)}`) }
    }
  })().finally(() => { warming = null })
  const warmLater = (ms: number): void => {
    if (warmAbort.signal.aborted) return
    clearTimeout(warmTimer)
    warmTimer = setTimeout(() => void warmSpares().catch(error => flog('spare', error)), ms).unref()
  }
  warmLater(process.env['ENGRAM_SPARES'] === '1' ? 2_000 : 60_000)
  const warmInterval = setInterval(() => void warmSpares().catch(error => flog('spare', error)), 60_000).unref()
  app.once('before-quit', () => { warmAbort.abort(); clearTimeout(warmTimer); clearInterval(warmInterval) })

  void checkpointsMoved(paths)
  setTimeout(() => void tasks.resume(() => team.resume()).catch((error) => flog('tasks', error)), 15_000).unref()

  ipcMain.handle('routines:wallDone', (_e, routineId: string, verdict: 'resolved' | 'skip') => {
    routineWallWaiters.get(String(routineId))?.(verdict === 'resolved' ? 'resolved' : 'skip')
  })

  ipcMain.handle('notes:list', () => ctx.store.getAll().map(toDto))

  ipcMain.handle('cards:list', async () => listCards(paths))

  ipcMain.handle('inbox:list', async () => {
    let files: string[] = []
    try {
      files = (await readdir(paths.inbox)).filter((f) => !f.startsWith('.'))
    } catch {
    }
    const entries = []
    for (const name of files.sort()) {
      const preview = await readHead(join(paths.inbox, name)).catch(() => '')
      entries.push({ name, preview })
    }
    return { files: entries, failures: lastFailures }
  })

  ipcMain.handle('librarian:pending', () => pendingWork(ctx))

  ipcMain.handle('sweep:run', async () => {
    if (isLibrarianBusy()) throw new Error('Filing is already running. Please wait for the current pass to finish.')
    broadcast({ type: 'sweep:start' })
    manualSweepInFlight = true
    stopRequested = false
    try {
      await revalidateEngines(ctx, false, false)
      if (ctx.engines.length === 0) throw new Error('No engine available — connect an AI to start auto-organizing.')
      const jobsRun: string[] = []
      const runEngine = ctx.engines[0]
      const report = await sweep(paths, ctx.engines, {
        ...LIBRARIAN_RUN_OPTS,
        views: await viewLines(),
        onJobStart: (job, index, total) => {
          jobsRun.push(job)
          broadcast({ type: 'sweep:job', job, index, total })
        },
        shouldStop: () => stopRequested,
      })
      lastFailures = report.failed
      noteRunOutcome(ctx, report, runEngine)
      void autoCommit(ctx, 'librarian: sweep')
      const dto = toReport(report)
      broadcast({ type: 'sweep:done', report: dto })
      broadcast({ type: 'vault:changed' })
      manualSweepInFlight = false
      const absorb = await loadAbsorbState(paths)
      if (absorb.pending.length > 0 && !stopRequested) void drainAbsorbQueue(ctx)
      else if (report.executed > 0) scheduleAutoTidy(ctx)
      return dto
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      broadcast({ type: 'sweep:error', message })
      throw err
    } finally {
      manualSweepInFlight = false
    }
  })

  ipcMain.handle('search:query', (_e, query: string, strict?: boolean) => {
    return ctx.store
      .search(query, { strict: strict === true })
      .slice(0, 30)
      .map((hit) => {
        const note = ctx.store.get(hit.id)
        return {
          id: hit.id,
          title: hit.title,
          status: hit.status,
          badge: note ? badgeOf(note) : '',
        }
      })
  })

  ipcMain.handle('engines:list', () => ctx.engines.map(engineDto))
  ipcMain.handle('engines:refresh', async () => {
    const { refreshEngines } = await import('./vault.js')
    const engines = await refreshEngines(ctx)
    const dtos = engines.map(engineDto)
    broadcast({ type: 'engines:changed', engines: engines.map(engineDto) })
    if (dtos.some(dto => dto.installed && dto.loggedIn)) warmLater(5_000)
    return dtos
  })


  ipcMain.handle('chat:send', async (_e, asked: unknown) => {
    const request = botChatRequest(asked)
    refuseLongMessage(request.message, threadKorean(request.message, request.history ?? []))
    if (request.message.trim().startsWith('/')) return sendChat(request)
    if (await talk(request.botId, request.message, request.attachments, request.turn, request.re)) return
    return tasks.chat(request)
  })
  const voice = registerSpeechIpc({
    primary: async () => (await quickPrimary(paths)).bot.id,
    signedIn: async () => !!await chatEngine(ctx.engines),
    korean: async () => await uiLang() === 'ko',
    system: () => Number.parseInt(process.getSystemVersion(), 10),
    typed: text => refuseLongMessage(text, threadKorean(text, [])),
    stop: channel => stopChat(channel),
    watch: tapBroadcast,
    friendRoom: isRoom,
    friend: (room, text) => friends.send(room, text),
    busy,
    say: async (channel, text) => { const said = await say(channel, text); broadcast({ type: 'room:changed', room: roomOfChannel(channel) ?? '' }); return said },
    start: async (room, text, pill) => {
      broadcast({ type: 'bot:quick', botId: room, message: text })
      if (!await talk(room, text, [])) await tasks.accept({ engineId: '', botId: room, channel: botChannel(room), message: text, history: await botHistory(paths, room), ...(pill ? { pill: true as const } : {}) }, 'user')
    },
  }, broadcast)

  async function sendChat(request: ChatRequestDto, recovery?: string, savedRoutine?: Routine, turn?: TaskTurn): Promise<void> {
    if ([...chatAborts].some(entry => entry.channel === (request.channel ?? 'panel'))) throw new Error('The previous turn is still stopping. Please try again shortly.')
    const controller = new AbortController()
    let ended = (): void => undefined
    const entry = { controller, channel: request.channel ?? 'panel', ended: new Promise<void>(resolve => { ended = resolve }) }
    const started = performance.now()
    if (!requestReceived.has(request)) requestReceived.set(request, new Date().toISOString())
    chatAborts.add(entry)
    answering.add(entry.channel)
    openFollowUps(entry.channel)
    turnGoals.set(entry.channel, request.message)
    if (request.turn) turnIds.set(entry.channel, request.turn)
    else turnIds.delete(entry.channel)
    workSoFar.delete(entry.channel)
    flog('chat-phase', JSON.stringify({ channel: entry.channel, phase: 'started' }))
    const releaseBrowser = holdAgentBrowser()
    const memoryWait = !request.scheduled && !savedRoutine && !turn?.quiet ? turnRunning() : undefined
    let slotWaitMs = 0
    try {
      if (savedRoutine?.task) await markRoutineRun(paths, savedRoutine.id, 'failed')
      return await withTurnPriority({ interactive: !request.scheduled && !savedRoutine && !turn?.quiet && !turn?.background, korean: threadKorean(request.message, request.history ?? []), say: line => broadcast({ type: 'bot:step', channel: entry.channel, line }), waited: ms => { slotWaitMs += ms } }, () => withModelCallContext({ channel: entry.channel, purpose: 'task' }, () => handleChatSend(request, controller.signal, recovery, savedRoutine, turn)))
    } finally {
      memoryWait?.()
      chatAborts.delete(entry)
      ended()
      answering.delete(entry.channel)
      closeFollowUps(entry.channel)
      turnGoals.delete(entry.channel); workSoFar.delete(entry.channel)
      void team.turnEnded(entry.channel).catch(error => flog('team', error))
      takeAsides(entry.channel)
      flog('chat-phase', JSON.stringify({ channel: entry.channel, phase: 'released', ms: Math.round(performance.now() - started), slotWaitMs, aborted: controller.signal.aborted }))
      releaseBrowser()
      if (savedRoutine?.task) {
        if (controller.signal.aborted) await markRoutineRun(paths, savedRoutine.id, 'aborted').catch(error => flog('routine', error))
        broadcast({ type: 'vault:changed' })
      }
    }
  }

  const botSchedule = (botId: string): ScheduleDeps => ({
    list: async () => (await loadBots(paths)).flatMap(bot => (bot.tasks ?? []).map(task => ({ ...task, owner: bot.name }))),
    runs: () => readRuns(paths),
    add: async (input) => { const task = await keepTask(paths, botId, input, watch => peekWatch(paths, watch)); broadcast({ type: 'bots:changed' }); broadcast({ type: 'notices:changed' }); return task },
    remove: (id) => removeScheduled(paths, id),
    change: async (id, to) => { const done = to === 'run' ? await runNow(standing, id) : await pauseKept(paths, id, to === 'pause', new Date()); broadcast({ type: 'bots:changed' }); return done },
    watchable: WATCHABLE,
  })

  const botToolSet = async (input: {
    named?: string
    said?: string
    channel: string; engine: Engine; settings: Awaited<ReturnType<typeof loadSettings>>; permission: PermissionMode; native: NativeTools | undefined
    attachments: Awaited<ReturnType<typeof readChatAttachments>>; earlierOutputs: Awaited<ReturnType<typeof linkedOutputs>>
    recovery: string | null | undefined; guided: boolean; webOnly: boolean; audit: (kind: AuditKind, rest: { tool?: string; url?: string; detail?: string }) => void
    primary?: boolean
  }): Promise<AgentTool[]> => {
    const { channel, engine, permission, native, attachments, earlierOutputs, recovery, guided, webOnly, audit } = input
    const at = placeOf(channel)
    await loadBrainConnections()
    const composed = new Set<string>(), turnId = randomUUID()
    const desk = !webOnly && permission !== 'plan' && engine.desktopToolIsolation === true
    const changed = (created: readonly string[] = []) => { broadcast({ type: 'bots:changed' }); broadcast({ type: 'notices:changed' }); if (created.length) greetNew(ctx, created, [...chatAborts].find(entry => entry.channel === channel)?.ended) }
    return fullMenu({
      paths,
      channel,
      log: flog,
      courier: agentBrowserAvailable()
        ? countedCourier(channel, appCourier({
            askBeforePress: team.askFor(channel, askBeforePress(channel, approvals, (detail) => audit('approval', { detail }))) ?? askBeforePress(channel, approvals, (detail) => audit('approval', { detail })),
            lane: channel,
            onLook: (url, covered) => audit('look', { url, detail: `${covered} secret field${covered === 1 ? '' : 's'} covered` }),
            onAside: (phase) => {
              broadcast({ type: 'bot:step', channel, line: `${phase}: ` })
              audit('step', { tool: phase })
            },
          }))
        : null,
      web: {
        batchReads: process.env.ENGRAM_BATCH_READS !== '0',
        skillNotes: () => ctx.store.getAll(),
        signIn: (url, signal) => { audit('wall', { url }); return signInFor(channel, (lane, confirm) => team.askFor(lane, confirm))(url, signal) },
        runProcedure: (id, slots, signal, again) => recovery
          ? Promise.resolve('The saved replay already ran. Inspect the current page and continue only unfinished work; do not replay it again.')
          : runProcedureForBot(id, slots, again === true, channel, signal),
        guided,
      },
      retrieve: noteSearch(ctx.store, meaning, flog),
      ...(desk ? { office: { outputs: taskOutputs(paths, async () => native?.cwd ?? await workFolderFor(paths, channel), composed, turnId), assertActive: () => assertDesktopTurnNotStopped(channel) } } : {}),
      ...(at ? { bot: { schedule: botSchedule(at.botId), changed, said: () => turnGoals.get(channel) ?? '', kept: (added: number) => broadcast({ type: 'bot:remembered', channel, botId: at.botId, added, touched: 0 }), picture: attachments.picture, here: () => at.room, rooms: room => broadcast({ type: 'room:changed', room }) } } : {}),
      ...(!webOnly && (!guided || engine.id === 'mock') && engine.desktopToolIsolation === true ? { files: { readable: [...attachments.paths, ...earlierOutputs.map((output) => output.path)], workFolder: native?.cwd ?? await workFolderFor(paths, channel), consent: { ask: what => team.askFor(channel, async () => 'approve')?.(what) ?? Promise.resolve('cancel'), korean: () => isKorean(turnGoals.get(channel) ?? turnGoals.get(leadOf(channel))), made: composed, turn: turnId }, host: appFileHost } } : {}),
      host: {
        activity: days => activitySummary(ctx, days),
        notifications: (app, days) => fromApp(ctx, app, days),
        approvals,
        preferences: settingsChat,
        confirm: async words => await team.askFor(channel, async () => 'approve')?.({ words, url: 'engram://preferences/' }) === 'approve',
        changed: () => broadcast({ type: 'bots:changed' }),
      },
      evidence: workEvidenceTools(paths, channel),
      attachments: attachments.tools,
      team: { runner: team, kit: { engine, workdir: engineCwd(paths), guided, said: () => turnGoals.get(channel) ?? '', toolsFor: lane => botToolSet({ ...input, channel: lane, native: undefined }), ...(at ? { make: async job => {
        const since = job.resumed?.since ?? Date.now(), said = job.resumed?.prompt ?? input.said ?? turnGoals.get(channel) ?? ''
        const made = await linkedOutputs(artifactDirectory(paths), [{ role: 'assistant', text: withFiles('', job.resumed?.made) }])
        const own = native && await botNativeTools({ paths, channel, home: homeFolders(), cwd: native.cwd, commands: commandSandbox(engine.id), mode: permission, attachedPaths: attachments.paths, named: input.named, ask: team.askFor(job.lane, async () => 'approve'), onStep: job.onStep, audit: (tool, detail) => audit('step', { tool, detail }) })
        const result = await makePart({ paths, botId: at.botId, engine, friends, history: [], ...(at.room !== at.botId ? { room: { id: at.room, name: '', speaker: '' } } : {}) }, said, job, await botToolSet({ ...input, channel: job.lane, native: own, earlierOutputs: [...earlierOutputs, ...made] }), own)
        await deliverOutputs(paths, native?.cwd ?? await workFolderFor(paths, channel), result, since, said)
        return result
      } } : {}) }, changed: () => { broadcast({ type: 'bots:changed' }); broadcast({ type: 'notices:changed' }) } },
      ...(desk ? { apps: { desk: appDesk(), office: appOffice, ask: what => team.askFor(channel, async () => 'approve')?.(what) ?? Promise.resolve('cancel'), engine, plan: handsPlan(engine, engineCwd(paths)), readable: async () => (await permissionsOff()).every(name => name === 'microphone'), step: line => broadcast({ type: 'bot:step', channel, line }) } } : {}),
      connectors: { client: connectors, allowed: connectorAddressRule(), named: () => input.said ?? '' },
      friends: { desk: friends, named: () => input.said ?? '', card: async what => await team.askFor(channel, async () => 'approve')?.(what) ?? 'cancel', file: async name => { const path = [...attachments.paths, ...earlierOutputs.map(output => output.path)].find(one => basename(one) === name), text = path ? await fileText(path) : undefined; return path && text !== undefined ? { text, attached: attachments.paths.includes(path) } : undefined } },
      plan: permission === 'plan',
    })
  }

  const warmingLeads = new Set<string>()
  async function warmLead(room: string): Promise<void> {
    const channel = botChannel(room)
    if (isRoom(room) || warmingLeads.has(room) || answering.has(channel)) return
    warmingLeads.add(room)
    try {
      const bot = (await loadBots(paths)).find(one => one.id === room), engine = await chatEngine(ctx.engines)
      if (!bot || !engine?.warm || engine.id === 'mock' || isLimited(engine.id, channel)) return
      const settings = await loadSettings()
      const tools = await botToolSet({ channel, engine, settings, permission: 'auto', native: undefined, attachments: await readChatAttachments(paths, undefined, new AbortController().signal), earlierOutputs: [], recovery: undefined, guided: false, webOnly: false, audit: () => undefined, primary: bot.primary === true })
      await answer({ paths, botId: bot.id, engine, friends, history: [] }, '', { internal: true, warm: true, ...leadJobOptions({ tools, context: () => ({}), tokenBudget: undefined, skills: async () => [], reportTurn: false, foreground: false, guided: false, memory: '', onScreen: '' }) })
    } catch (error) { flog('warm', error) } finally { warmingLeads.delete(room) }
  }

  async function handleChatSend(request: ChatRequestDto, signal: AbortSignal, recovery?: string, savedRoutine?: Routine, turn?: TaskTurn): Promise<void> {
    const webOnly = savedRoutine?.task?.surface === 'web'
    const channel = request.channel ?? 'panel'
    const bot = (await loadBots(paths)).find((b) => b.id === request.botId)
    if (!bot) throw new Error('This chat has no bot.')
    const titled = titleWords(request, turn)
    const firstTitle = titled !== undefined && isUntitledBotName(bot.name) && secretsIn(titled).length === 0 ? await renameBot(paths, bot.id, titleFromMessage(titled)) : undefined
    if (firstTitle) broadcast({ type: 'bots:changed' })
    await rememberSelections([channel])
    let askShown = false
    const showAsk = (): void => { if (request.scheduled && !turn?.quiet && !askShown) { askShown = true; broadcast({ type: 'bot:scheduled', botId: bot.id, message: request.message }) } }
    const recordAsk = async (): Promise<void> => {
      showAsk()
      if (recordedRequests.has(request)) return
      recordedRequests.add(request)
      if (recovery || turn?.quiet || turn?.stored) return
      await appendBotTurn(paths, bot.id, { role: 'user', text: withoutSecrets(request.message, request.message), at: requestReceived.get(request) ?? new Date().toISOString(), ...(request.attachments?.length ? { attachments: request.attachments } : {}), ...(request.scheduled ? { scheduled: true } : {}), ...(request.turn ? { turn: request.turn } : {}), ...(request.re ? { re: request.re } : {}) })
    }
    const settings = await loadSettings()
    const engine = await chatEngine(ctx.engines)
    try { assertDesktopChatEngine(channel, engine) }
    catch (error) { if (turn?.quiet) throw error; broadcast({ type: 'chat:error', channel, message: error instanceof Error ? error.message : 'Computer access is unavailable for this connection.' }); return }
    const view = turn?.room && await roomView(paths, turn.room.id)
    if (turn?.room && !view) return
    const speaker = view ? { id: bot.id, name: bot.name.trim() } : undefined
    if (view && speaker) broadcast({ type: 'chat:token', channel, text: '' })
    const transcript = await readBotTranscript(paths, view ? view.id : bot.id)
    const inRoom = view ? roomTurns(transcript, turn?.room?.turn) : undefined
    if (turn && view) turn = withContext(turn, roomNote(view, bot.id, inRoom?.said ?? [], !!turn.room?.unaddressed))
    const quoted = request.re ? transcript.find(one => one.id === request.re) : undefined
    if (turn && quoted) turn = withContext(turn, replyNote({ ...quoted, text: withAttached(quoted.text, quoted.attachments) }, bot.id))
    const savedHistory = (inRoom ? inRoom.history : turn?.peer ? peerHistory(transcript) : transcript.filter(one => !one.progress && !one.error && !one.sent && !one.card && !one.inbox && !(turn?.ask && one.key === turn.ask))).map(turn => turn.files?.length ? { ...turn, text: withFiles(turn.text, turn.files) } : turn)
    if (!request.scheduled || turn) await recordAsk()
    const sayHeld = async (said: string, resend: boolean): Promise<void> => {
      await recordAsk()
      await appendBotTurn(paths, bot.id, { role: 'assistant', text: said, at: new Date().toISOString() })
      turnOutcomes.set(channel, { answer: said, asked: true, unfinished: true, steps: 0 })
      broadcast({ type: 'chat:done', channel, text: said, ...(resend ? { resend } : {}) })
    }
    if (!engine || isLimited(engine.id, channel)) {
      if (turn) throw engine ? new QuotaError() : new AuthError()
      const korean = threadKorean(request.message, savedHistory)
      await sayHeld(engine ? usageLimitMessage(korean, limitedAt(engine.id, channel)) : signInMessage(korean), !engine)
      return
    }
    const attachmentIds = chatAttachmentIds(request.attachments, savedHistory)
    const attachments = await readChatAttachments(paths, attachmentIds, signal)
    const earlierOutputs = await linkedOutputs(artifactDirectory(paths), savedHistory)
    const deliverAnswer = async (
      rawText: string,
      options: readonly string[] = [],
      files: readonly FileCard[] = [],
    ): Promise<void> => {
      const cleaned = finishProgress(channel, rawText)
      if (turn && !turnOutcomes.get(channel)?.asked) {
        await recordAsk()
        return
      }
      await recordAsk()
      const said = newTurnId()
      const kept = await appendBotTurn(paths, bot.id, { role: 'assistant', text: cleaned, work: progressWork(channel), at: shownAt(channel), id: said, ...(turn?.asked ? { asked: withoutSecrets(turn.asked, turn.asked) } : {}), ...(files.length ? { files: [...files] } : {}), ...(options.length ? { options: [...options] } : {}) }).then(() => true, error => { flog('chat-answer-save', error); return false })
      const outcome = turnOutcomes.get(channel)
      if (!kept && outcome) turnOutcomes.set(channel, { ...outcome, unkept: true })
      if (firstTitle) {
        void asBackground(() => titleFor(engine, engineCwd(paths), titled!, cleaned))
          .then(async (name) => {
            if (!name || name === firstTitle) return
            const now = (await loadBots(paths)).find((one) => one.id === bot.id)
            if (!now || now.name !== firstTitle) return
            await renameBot(paths, bot.id, name)
            broadcast({ type: 'bots:changed' })
          })
          .catch(() => undefined)
      }
      answering.delete(channel)
      broadcast({ type: 'chat:done', channel, text: cleaned, id: said, ...(options.length ? { options: [...options] } : {}), ...(files.length ? { files: [...files] } : {}) })
      markEngineOk(engine.id, (engine as Engine & { accountProfile?: string }).accountProfile)
    }

    const guided = !engine.runTools && engine.id !== 'claude' && engine.id !== 'codex'
    await syncPersonNote(paths).catch((error) => flog('bot-memory', error))
    const memory = [await workGuide(paths), await workMapShortcuts(ctx), taskRecall(ctx.store, request.message)].filter(Boolean).join('\n\n')
    const audit = (kind: AuditKind, rest: { tool?: string; url?: string; detail?: string }): void => {
      void appendAudit(paths, { kind, channel, bot: bot.name, ...rest }).catch((err) => flog('audit-failed', err))
    }
    const onScreen = screenLine(laneState(channel), laneLastUrl(channel))
    const reportTurn = turn?.report === true && !guided && !recovery && !savedRoutine && !attachments.paths.length
    let resendIn: number | undefined
    let toolStarted = false
    let firstKept: { key: string; text: string } | undefined
    let afterAnswer: (() => Promise<void>) | undefined
    try {
      assertDesktopChatEngine(channel, engine)
      const stored = await readResume(paths, bot.id, savedHistory, view?.id)
      const resume = stored.text
      const record = turnRecord(paths, bot.id, messageWords(request.message, request.attachments), view?.id)
      const skillLedger = await readSkillsLedger(paths)
      const permission = 'auto' as PermissionMode
      const workFolder = settings.nativeTools !== false ? engine.claimWorkFolder?.(channel, await workFolderFor(paths, channel)) ?? await workFolderFor(paths, channel) : await workFolderFor(paths, channel)
      await rememberWorkFolder(paths, channel, workFolder)
      takeTurnScripts(channel)
      const named = [request.message, ...savedHistory.filter(one => one.role === 'user').map(one => one.text)].join('\n')
      const native = (engine.id === 'claude' || engine.id === 'codex') && settings.nativeTools !== false
        ? await botNativeTools({ paths, channel, home: homeFolders(), cwd: workFolder, commands: commandSandbox(engine.id), mode: permission, attachedPaths: attachments.paths, named, ask: team.askFor(channel, async () => 'approve'), onStep: (line) => { toolStarted = true; broadcast({ type: 'bot:step', channel, line }) }, audit: (tool, detail) => audit('step', { tool, detail }) })
        : undefined
      const nativeSince = Date.now()
      await record.start()
      flog('chat-phase', JSON.stringify({ channel, phase: 'runtime-starting', model: aiSelection(settings, channel).model, preparationMs: Date.now() - Date.parse(requestReceived.get(request) ?? new Date().toISOString()) }))
      let firstToken = true
      let tokensUsed = 0
      const everyTool = (await botToolSet({ channel, engine, settings, permission, native, attachments, earlierOutputs, recovery, guided, webOnly, audit, primary: bot.primary === true, named, said: [withAttached(request.message, request.attachments), ...attachments.codes].join('\n') }))
      const reporting = reportTurn ? (await listTasks(paths)).find(task => task.state === 'running' && task.botId === bot.id) : undefined
      const rewriting = !!reporting && !!await keptTurn(paths, view?.id ?? bot.id, resultKey(reporting.id))
      const peer = turn?.peer && peerWork(turn.peer, everyTool, await team.asking(channel), 1, () => takeNotes(channel))
      peer?.handed.addEventListener('abort', () => closeFollowUps(channel), { once: true })
      const steered: string[] = []
      const appFirst = request.pill && turn && !recovery && !peer ? everyTool.find(tool => tool.name === USE_APP) : undefined
      if (appFirst) audit('step', { tool: USE_APP })
      const appRan = appFirst && await appFirst.run({ goal: request.message.trim() }, { task: request.message, signal })
      signal.throwIfAborted()
      if (appRan) audit('result', { tool: USE_APP, detail: appRan })
      if (turn && appRan && !startedNothing(appRan)) turn = withContext(turn, deskRanNote(appRan))
      const loop = {
        onUsage: tokens => { tokensUsed += tokens },
        waitingForPerson: () => tasks.waitingForPerson(channel) || pressAskWaiters.has(channel) || routineWaiting.has(channel) || permissionWaiting(channel),
        onToolStart: () => { toolStarted = true },
        takeSteer: () => { const said = takeFollowUps(channel); steered.push(...said); return said }, steered: signal => followUpSaid(channel, signal),
        compactObservations: process.env.ENGRAM_COMPACT_OBSERVATIONS !== '0',
        onMetric: metric => flog('harness', JSON.stringify({ ...metric, channel })),
        onStep: (line) => {
          broadcast({ type: 'bot:step', channel, line })
          if (turn?.peer) notePartStep(turn.peer.at, line)
          const said = /^([a-z_]+): ([^]*)$/.exec(line)
          if (said && /^(open|read|look|press|page_steps|scroll|hover|type_text|choose|reveal|desktop_|read_desktop|look_desktop|open_app)/.test(said[1]!)) clearApplicationWork(channel)
          audit('step', said ? { tool: said[1]!, detail: said[2]! } : { detail: line })
        },
        onStart: () => peer?.begin(),
        onToken: text => { if (firstToken) { firstToken = false; showAsk(); flog('chat-phase', JSON.stringify({ channel, phase: 'first-token', ms: Date.now() - nativeSince })) }; if (!signal.aborted && !peer && !view?.group && !rewriting) broadcast({ type: 'chat:token', channel, text }) },
        ...(stored.plan ? { plan: stored.plan } : {}),
        onPlan: (plan, finding) => record.plan(plan, finding),
        onObservation: (tool: string, observation: string, committed?: Record<string, unknown>) => {
          const written = record.observe(tool, observation, committed)
          if (process.env['ENGRAM_STEP_DETAIL'] === '1')
            broadcast({ type: 'bot:step', channel, line: `  <- ${tool}: ${observation.slice(0, 300).replace(/\n/g, ' ')}` })
          broadcast({ type: 'bot:observed', channel })
          audit('result', { tool, detail: observation })
          return written
        },
      } satisfies AnswerOptions
      const ran = await answer({ paths, botId: bot.id, engine: team.leadEngine(channel, engine), friends, ...(view && speaker ? { room: { id: view.id, name: view.name, speaker: speaker.name } } : {}), history: savedHistory.map((turn) => ({ role: turn.role, text: withAttached(turn.text, turn.attachments), at: turn.at, attachments: turn.attachments, ...(turn.by ? { by: turn.by } : {}), ...(turn.options ? { options: turn.options } : {}) })) }, withAttached(request.message, request.attachments), {
        ...(peer && turn?.teammate ? { signal: AbortSignal.any([signal, peer.handed]), internal: true, role: 'teammate' as const, teammate: turn.teammate, language: turn.peer!.language, tools: peer.tools, tokenBudget: turn?.tokenBudget, ...peer.limits } : {
          signal,
          internal: !!turn?.quiet,
          waits: !!turn?.waits,
          scheduled: !!request.scheduled,
          pass: !!turn?.room?.unaddressed,
          onUnsaid: () => { if (!signal.aborted && !view?.group) broadcast({ type: 'chat:token', channel, text: '', reset: true }) },
          ...(view ? {} : { onFirst: async (text: string) => {
            const id = newTurnId(), key = `first:${id}`, said = finishProgress(channel, text)
            firstKept = { key, text: said }
            const kept = await recordAsk().then(() => appendBotTurn(paths, bot.id, { id, key, role: 'assistant', text: said, at: shownAt(channel) })).then(() => true, error => { flog('chat-first-save', error); return false })
            if (kept && !signal.aborted) broadcast({ type: 'chat:first', channel, id, key, text: said })
          } }),
          ...leadJobOptions({ tools: everyTool, context: () => ({ attachments: attachments.context, recovery, turn: turn?.context, team: team.note(channel, view?.id), outputs: priorOutputLines(earlierOutputs), plan: permission === 'plan' }), tokenBudget: turn?.tokenBudget, skills: async () => await skillShortlist(annotateStaleCards(await listSkills(paths), skillLedger, ctx.store.getAll()), skillLedger, request.message), reportTurn, foreground: !reportTurn && !request.scheduled && !savedRoutine && !turn?.background, resume, guided, memory, onScreen, native }),
        }),
        ...loop,
      })
      if (ran.passed && !signal.aborted) broadcast({ type: 'chat:done', channel, text: '' })
      peer?.end()
      const closing = peer?.last()
      const last = closing && turn?.teammate && !signal.aborted ? { signal: AbortSignal.any([signal, closing.signal]), internal: true, role: 'teammate' as const, teammate: turn.teammate, language: turn.peer!.language, tools: closing.tools, tokenBudget: turn?.tokenBudget, onUsage: loop.onUsage } : undefined
      const closed = closing && last ? (await inCallerSlot(() => answer({ paths, botId: bot.id, engine: team.leadEngine(channel, engine), friends, history: [] }, closing.prompt, last))).result : undefined
      const own = partWrote(ran.result, closed)
      peer?.done()
      const back = peer?.back()
      if (!own && !back && (closing || peer?.timedOut()) && !signal.aborted) { turnOutcomes.set(channel, { answer: '', asked: false, unfinished: false, steps: 0, tokensUsed, cause: 'timed-out' }); return }
      if (!own && (!back || signal.aborted)) throw ran.failure
      const result: AgentLoopResult = back ? { fellBack: false, ...own, answer: peer!.said(), steps: own?.steps ?? [] } : own!
      flog('chat-phase', JSON.stringify({ channel, phase: 'runtime-finished', ms: Date.now() - nativeSince }))
      signal.throwIfAborted()
      clearApplicationWork(channel)
      endDesktopTurn(channel)
      await deliverOutputs(paths, native?.cwd ?? workFolder, result, nativeSince, request.message)
      result.files = [...result.files ?? [], ...teamFiles(reporting).filter(card => !result.files?.some(one => one.href === card.href))]
      const linked = (): string => result.answer.trim() || !firstKept ? withFiles(result.answer, result.files) : firstKept.text
      const finished = canLearnTurn(result)
      turnOutcomes.set(channel, { tokensUsed, ...(ran.passed ? { passed: true as const } : {}), ...(ran.delegated ? { delegated: true as const } : {}), budgetExhausted: result.budgetExhausted, answer: linked(), asked: !!result.asked, unfinished: !ran.delegated && !!(result.incomplete || result.stopped), unfinishedReason: result.incomplete || (result.stopped ? result.answer : undefined), steps: result.steps.length, trail: result.steps, files: result.files, said: saidSoFar(channel), ...(back ? { handBack: back } : {}), ...(firstKept && !result.answer.trim() ? { firstKey: firstKept.key } : {}), ...(!result.asked && !result.stopped && !result.budgetExhausted && !result.incomplete && linked().trim() ? { delivered: true } : {}) })
      if ((!turn || result.asked) && (result.answer.trim() || result.files.length)) {
        await deliverAnswer(result.answer, result.asked ? result.options : [], result.files)
        flog('chat-phase', JSON.stringify({ channel, phase: 'answer-delivered', ms: Date.now() - nativeSince }))
      } else if (request.scheduled && !turn) {
        if ((await listTasks(paths)).some(job => job.botId === bot.id && job.state === 'running' && (backgroundOpen(job) || lateOwed(job) || resultOwed(job)))) await recordAsk()
        else if (askShown) broadcast({ type: 'bot:quiet', botId: bot.id })
      } else if (!turn && ran.first !== undefined) {
        answering.delete(channel)
        broadcast({ type: 'chat:done', channel, text: '' })
      } else if (!turn) throw new EngineCallError(EMPTY_REPLY, 'crash')
      afterAnswer = async () => {
        if (finished) await recordSkillUse(paths, result).catch(error => flog('skill-use', error))
        if (savedRoutine?.task) {
          await markRoutineRun(paths, savedRoutine.id, finished ? 'done' : 'failed')
          broadcast({ type: 'vault:changed' })
        }
        await record.end(result, [...stored.unread, ...steered])
        const visited = successfulTurnSteps(result.steps).filter(step => step.tool === 'open_page' && typeof step.args['url'] === 'string').map(step => String(step.args['url']))
        if (visited.length) {
          await recordBotSites(paths, bot.id, visited).catch(error => flog('site-history', error))
          for (const value of visited) { try { visitedOrigins.add(new URL(value).origin) } catch {} }
          broadcast({ type: 'bots:changed' })
        }
        const completed = {
          message: request.message,
          steps: (finished ? result.steps : []).map((step) => ({ tool: step.tool, args: step.args, observation: step.observation, ...(step.seeded ? { seeded: true } : {}) })),
          keepGoal: undefined as string | undefined,
          execution: aiSelection(settings, channel),
          scripts: takeTurnScripts(channel),
        }
        lastTurns.set(bot.id, completed)
        const filingEngine = ctx.engines[0]
        const previousAnswer = [...request.history].reverse().find((turn) => turn.role === 'assistant')?.text
        if (!turn?.quiet && finished && filingEngine) {
          void asBackground(() => tierPurpose.run('memory', () => rememberTurn({
            engine: filingEngine,
            workdir: engineCwd(paths),
            paths,
            botId: bot.id,
            message: request.message,
            answer: result.answer,
            ...(previousAnswer ? { previous: previousAnswer } : {}),
            places: [...new Set(visited.map(url => safeAddress(url)).filter((url): url is string => !!url))].slice(-6),
          }))).catch(error => flog('bot-memory', error))
          void asBackground(() => tierPurpose.run('memory', () => sortOldFacts({ engine: filingEngine, workdir: engineCwd(paths), paths })))
        }
      }
    } catch (err) {
      if (signal.aborted) return
      const said = err instanceof Error ? err.message : String(err)
      const kind = err instanceof EngineCallError ? err.kind : classifyEngineError(said)
      if (kind === 'quota') noteLimited(engine.id, channel, (err instanceof QuotaError ? err.retryAfterMs : undefined) ?? claudeRetryAfterMs(said))
      if (turn) { void noteEngineFailure(engine, kind, ctx).then(() => revalidateEngines(ctx)); throw err }
      const korean = threadKorean(request.message, savedHistory)
      if (kind === 'quota') {
        const question = `${usageLimitMessage(korean, limitedAt(engine.id, channel))}${!toolStarted ? '' : korean ? ' 이미 일부 작업이 진행됐을 수 있어서, 다시 시작하면 남은 것만 이어서 할게요.' : ' Some steps may already have run, so when I resume I will continue only the unfinished part.'}`
        turnOutcomes.set(channel, { answer: question, asked: true, unfinished: true, steps: 0 })
        await deliverAnswer(question)
        return
      }
      if (kind === 'auth') await sayHeld(signInMessage(korean), true)
      else if ((kind === 'outage' || said === EMPTY_REPLY) && !toolStarted && !outageRetried.has(request)) {
        outageRetried.add(request)
        resendIn = kind === 'outage' ? OUTAGE_RESEND_MS : 0
        if (kind === 'outage') broadcast({ type: 'bot:step', channel, line: `outage: ${brainName(engine.id)}` })
      }
      else {
        const stored = await recordAsk().then(() => appendBotTurn(paths, bot.id, { role: 'assistant', text: withoutSecrets(said, request.message), at: new Date().toISOString(), error: true, ...(kind ? { errorKind: kind } : {}), provider: brainName(engine.id), ...(request.turn ? { turn: request.turn } : {}) })).then(() => true, (error) => { flog('chat-error-save', error); return false })
        broadcast({ type: 'chat:error', channel, message: said, kind, provider: brainName(engine.id) })
        if (stored) turnOutcomes.set(channel, { answer: '', asked: false, unfinished: true, steps: 0, errored: said })
      }
      void noteEngineFailure(engine, kind, ctx).then(() =>
        revalidateEngines(ctx),
      )
    } finally {
      clearApplicationWork(channel)
      endDesktopTurn(channel); endQuietTurn(channel); jobEnded(channel); forgetPermissionGiveUp(channel)
      warmLater(3_000)
      armIdleClose()
    }
    await afterAnswer?.().catch(error => flog('chat-after-answer', error))
    if (resendIn !== undefined && !signal.aborted) {
      await delay(resendIn, undefined, { signal }).catch(() => undefined)
      if (signal.aborted) return
    }
    if (resendIn !== undefined && !signal.aborted) {
      broadcast({ type: 'chat:token', channel, text: '', reset: true })
      return handleChatSend(request, signal, recovery, savedRoutine, turn)
    }
  }
  return voice
}

export function registerEngineIpc(): void {
  registerAccountIpc(async () => { await onEnginesChanged?.() })
  const cloudId = (id: unknown): 'claude' | 'codex' => {
    if (id !== 'claude' && id !== 'codex') throw new Error('unknown cloud brain')
    return id
  }
  ipcMain.handle('engines:states', async (_e, ids?: unknown) => {
    if (ids !== undefined && (!Array.isArray(ids) || ids.length > 2)) throw new Error('Invalid providers')
    const profiles = { claude: activeAccountProfile('claude'), codex: activeAccountProfile('codex') }
    const states = await engineStates(ids === undefined ? undefined : (ids as unknown[]).map(cloudId))
    if (profiles.claude === activeAccountProfile('claude') && profiles.codex === activeAccountProfile('codex')) await onFilingProbe?.(states)
    return states
  })
  ipcMain.handle('engines:installClaude', async () => {
    await installClaudeRuntime()
    await onEnginesChanged?.()
    broadcast({ type: 'engines:changed', engines: await engineStates() })
  })
  ipcMain.handle('engines:claudeInstallHelp', () => shell.openExternal(CLAUDE_INSTALL_HELP))
  registerConnectionIpc(async (provider) => {
    cloudEngine(provider).forgetStatus?.()
    await onEnginesChanged?.()
    broadcast({ type: 'engines:changed', engines: await engineStates() })
  })
  ipcMain.handle('engines:logins', () => engineLogins())
  ipcMain.handle('engines:cancelLogin', (_e, id: unknown, profile?: string) => cancelEngineLogin(cloudId(id), profile))
  ipcMain.handle('engines:openLogin', (_e, id: unknown, profile?: string) => reopenEngineLogin(cloudId(id), profile))
  ipcMain.handle('engines:connect', async (_e, id: unknown, profile?: string) => {
    const chosenProfile = profile ?? activeAccountProfile(cloudId(id))
    const result = await connectEngine(cloudId(id), chosenProfile)
    if (result.ok) {
      markEngineOk(cloudId(id), chosenProfile)
      broadcast({ type: 'models:changed' })
    }
    void onEnginesChanged?.().catch((error) => flog('engines', error))
    return result
  })
  ipcMain.handle('engines:disconnect', async (_e, id: unknown) => {
    await disconnectEngine(cloudId(id))
    broadcast({ type: 'models:changed' })
    await onEnginesChanged?.()
  })
}
