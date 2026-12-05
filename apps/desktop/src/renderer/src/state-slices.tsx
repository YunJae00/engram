import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { AppState } from './state.js'

type ShellState = Pick<
  AppState,
  | 'activity'
  | 'setActivity'
  | 'engines'
  | 'pendingWork'
  | 'toast'
  | 'showToast'
  | 'refresh'
  | 'vaultReady'
  | 'vaultError'
  | 'enginesDetected'
  | 'openNote'
>

type BotState = Pick<
  AppState,
  | 'routine'
  | 'startRoutine'
  | 'pressAsks'
  | 'answerPressAsk'
  | 'routineSubmit'
  | 'routineWall'
  | 'answerRoutineWall'
  | 'answerRoutineSubmit'
>

type TopBarState = Pick<
  AppState,
  | 'activity'
  | 'engines'
  | 'sweepStatus'
  | 'filing'
  | 'absorb'
  | 'sweepJob'
  | 'showToast'
  | 'vaultReady'
>

const ShellCtx = createContext<ShellState | null>(null)
const BotCtx = createContext<BotState | null>(null)
const TopBarCtx = createContext<TopBarState | null>(null)

function required<T>(value: T | null): T {
  if (!value) throw new Error('AppProvider missing')
  return value
}

export function useShellState(): ShellState {
  return required(useContext(ShellCtx))
}

export function useBotState(): BotState {
  return required(useContext(BotCtx))
}

export function useTopBarState(): TopBarState {
  return required(useContext(TopBarCtx))
}

export function StateSlices({ state, children }: { state: AppState; children: ReactNode }) {
  const shell = useMemo<ShellState>(
    () => ({
      activity: state.activity,
      setActivity: state.setActivity,
      engines: state.engines,
      pendingWork: state.pendingWork,
      toast: state.toast,
      showToast: state.showToast,
      refresh: state.refresh,
      vaultReady: state.vaultReady,
      vaultError: state.vaultError,
      enginesDetected: state.enginesDetected,
      openNote: state.openNote,
    }),
    [
      state.activity,
      state.engines,
      state.pendingWork,
      state.toast,
      state.refresh,
      state.vaultReady,
      state.vaultError,
      state.enginesDetected,
      state.openNote,
    ],
  )
  const bot = useMemo<BotState>(
    () => ({
      routine: state.routine,
      startRoutine: state.startRoutine,
      pressAsks: state.pressAsks,
      answerPressAsk: state.answerPressAsk,
      routineSubmit: state.routineSubmit,
      routineWall: state.routineWall,
      answerRoutineWall: state.answerRoutineWall,
      answerRoutineSubmit: state.answerRoutineSubmit,
    }),
    [
      state.routine,
      state.startRoutine,
      state.pressAsks,
      state.answerPressAsk,
      state.routineSubmit,
      state.routineWall,
      state.answerRoutineWall,
      state.answerRoutineSubmit,
    ],
  )
  const topBar = useMemo<TopBarState>(
    () => ({
      activity: state.activity,
      engines: state.engines,
      sweepStatus: state.sweepStatus,
      filing: state.filing,
      absorb: state.absorb,
      sweepJob: state.sweepJob,
      showToast: state.showToast,
      vaultReady: state.vaultReady,
    }),
    [
      state.activity,
      state.engines,
      state.sweepStatus,
      state.filing,
      state.absorb,
      state.sweepJob,
      state.vaultReady,
    ],
  )

  return (
    <ShellCtx.Provider value={shell}>
      <TopBarCtx.Provider value={topBar}>
        <BotCtx.Provider value={bot}>{children}</BotCtx.Provider>
      </TopBarCtx.Provider>
    </ShellCtx.Provider>
  )
}
