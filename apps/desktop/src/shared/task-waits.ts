export const EMPLOYEES_REPORT_LOG = 'Waiting for the employees\' report'

interface WaitingTask { state: string; question?: string | undefined; approvals: readonly { answer?: unknown }[]; awaitingEmployees?: boolean | undefined }
export const awaitingEmployees = (task: WaitingTask): boolean =>
  task.state === 'waiting' && !task.question && !task.approvals.some(approval => !approval.answer) && task.awaitingEmployees === true

export const openApprovals = <T extends { answer?: unknown }>(task: { state: string; question?: string | undefined; approvals: readonly T[] }): T[] =>
  (task.state === 'running' || task.state === 'waiting') && !task.question ? task.approvals.filter(approval => !approval.answer) : []

export const openQuestion = (task: { state: string; question?: string | undefined }): boolean => task.state === 'waiting' && !!task.question
