import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const e2e = join(root, 'apps/desktop/e2e')
const SMOKE = ['shell.spec.ts']
const AREAS = [
  [/notices|Notices|schedule/, ['tasks.spec.ts', 'routines.spec.ts', 'layout.spec.ts']],
  [/session-menu|office-tools/, ['chat.spec.ts', 'page-hands.spec.ts']],
  [/native\/desktop\/|desktop-quiet|desktop-agent|desktop-control|desktop-host|desktop-access|desktop-sequence|desktop-overlay|application-work|desktop-tools|desktop-quiet-tools/, ['computer-control.spec.ts', 'developers-unreachable.spec.ts']],
  [/engine-|brain-connections|KeyConnection|account-profiles|codex-|claude-runtime|engine-signin|EngineSettings|ModelPicker|ai-selection/, ['engine-settings.spec.ts', 'key-connections.spec.ts', 'ai-card-layout.spec.ts', 'ai-recovery.spec.ts', 'connection-state.spec.ts', 'developers-unreachable.spec.ts']],
  [/agent-session|agent-loop|agent-prompt|task-runner|task-result|result-check|chat|Composer|Conversation|conversation|queued|interim|evidence/, ['chat.spec.ts', 'chat-attachments.spec.ts', 'chat-save.spec.ts', 'queued-messages.spec.ts', 'quick-bot.spec.ts', 'conversation-polish.spec.ts', 'list-rows.spec.ts']],
  [/renderer\/src\/App\.tsx|\.css$|Shell|layout|Sidebar|activity|Tour|onboarding|Onboarding|appearance|update/, ['layout.spec.ts', 'shell.spec.ts', 'appearance.spec.ts', 'activity-ui.spec.ts', 'onboarding.spec.ts']],
  [/routine|learning/, ['routines.spec.ts']],
  [/browser|page-|web-|live-view|mirror|preview|agent-courier|bot-tools|search-|stalled-/, ['page-hands.spec.ts', 'page-front.spec.ts', 'browser-preview.spec.ts', 'native-browser.spec.ts', 'live-view.spec.ts', 'chat.spec.ts']],
  [/markdown|Answer|BotWork|BotsView|ReplyChips|Choices|Thinking/, ['chat.spec.ts', 'conversation-polish.spec.ts', 'queued-messages.spec.ts', 'routines.spec.ts', 'shell.spec.ts']],
  [/developer|workspace|artifact/, ['developers-unreachable.spec.ts', 'tasks.spec.ts', 'artifact.spec.ts', 'workspace-delete.spec.ts']],
  [/index\.ts$|ipc\.ts$|vault|settings\.ts|reset|quit|boot/, ['shell.spec.ts', 'app-reset.spec.ts', 'background-workers.spec.ts', 'chat.spec.ts']],
  [/friend|engine\/mock\.ts$|electron\.vite\.config|room-window|RoomView|rooms\.ts$|TaskApprovals|AppSidebar|main\/index\.ts$|ipc\.ts$|list\/|list-rows/, ['friend-link.spec.ts', 'friend-sheet.spec.ts']],
]

const base = process.env.ENGRAM_CHECK_BASE || 'origin/main'
const args = process.argv.slice(2)
const listOnly = args.includes('--list')
const given = args.filter(arg => !arg.startsWith('--'))
const shard = args.filter(arg => arg.startsWith('--shard='))
const everySpec = () => readdirSync(e2e).filter(name => name.endsWith('.spec.ts'))

function versionOnly(path) {
  if (!/^(apps\/desktop\/)?package\.json$/.test(path)) return false
  try {
    const before = JSON.parse(execFileSync('git', ['show', `${base}:${path}`], { cwd: root, encoding: 'utf8' }))
    const after = JSON.parse(readFileSync(join(root, path), 'utf8'))
    delete before.version; delete after.version
    return JSON.stringify(before) === JSON.stringify(after)
  } catch { return false }
}

function changedPaths() {
  const out = (cmd) => execFileSync('git', cmd, { cwd: root, encoding: 'utf8' })
  const lines = [...out(['diff', '--name-only', `${base}...HEAD`]).split('\n'), ...out(['diff', '--name-only', 'HEAD']).split('\n'), ...out(['ls-files', '--others', '--exclude-standard']).split('\n')]
  return [...new Set(lines.map(line => line.trim()).filter(Boolean))]
}

const paths = given.length ? given : changedPaths()
const chosen = new Set(SMOKE)
for (const path of paths) {
  const normalized = path.replace(/\\/g, '/')
  if (versionOnly(normalized)) continue
  if (/(^|\/)package\.json$|^pnpm-[^/]+\.yaml$/.test(normalized)) {
    for (const spec of everySpec()) chosen.add(spec)
    continue
  }
  if (/\.(md|txt|png|ico|svg)$/.test(normalized)) continue
  if (/^scripts\/(e2e-|check-)[^/]+\.mjs$/.test(normalized)) continue
  if (/(^|\/)test\/.*\.test\.ts$/.test(normalized)) continue
  if (/^apps\/desktop\/e2e\//.test(normalized) && normalized.endsWith('.spec.ts')) { if (existsSync(join(e2e, normalized.split('/').pop()))) chosen.add(normalized.split('/').pop()); continue }
  if (/^apps\/desktop\/(src\/renderer\/|e2e\/)/.test(normalized)) { for (const spec of everySpec()) chosen.add(spec); continue }
  let matched = false
  for (const [pattern, specs] of AREAS) if (pattern.test(normalized)) { matched = true; for (const spec of specs) chosen.add(spec) }
  if (!matched) for (const spec of everySpec()) chosen.add(spec)
}
const specs = [...chosen].sort()
for (const spec of specs) if (!existsSync(join(e2e, spec))) throw new Error(`Mapped spec does not exist: ${spec}`)
console.log(`${paths.length} changed path(s) → ${specs.length} spec(s): ${specs.join(' ')}`)
if (listOnly) process.exit(0)
if (specs.length === 0) process.exit(0)
const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--pass-with-no-tests', ...shard, ...specs.map(spec => `e2e/${spec}`)], { cwd: join(root, 'apps/desktop'), stdio: 'inherit', windowsHide: true })
if (result.error) throw result.error
process.exit(result.status ?? 1)
