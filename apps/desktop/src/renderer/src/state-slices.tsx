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

const ShellCtx = createContext<ShellState | null>(null)
const BotCtx = createContext<BotState | null>(null)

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
  return (
    <ShellCtx.Provider value={shell}>
      <BotCtx.Provider value={bot}>{children}</BotCtx.Provider>
    </ShellCtx.Provider>
  )
}
