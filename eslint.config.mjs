import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

const KOREAN_IN_CODE = 'Put Korean text in the locale catalog or the system prompt file; never match Korean words in code.'
const KOREAN_TODAY = [
  'apps/desktop/src/main/activity-watch.ts',
  'apps/desktop/src/main/agent-courier.ts',
  'apps/desktop/src/main/approval-tools.ts',
  'apps/desktop/src/main/approvals.ts',
  'apps/desktop/src/main/aside-ipc.ts',
  'apps/desktop/src/main/away-summary.ts',
  'apps/desktop/src/main/bot-title.ts',
  'apps/desktop/src/main/desktop-agent.ts',
  'apps/desktop/src/main/desktop-opt-in.ts',
  'apps/desktop/src/main/desktop-outcome.ts',
  'apps/desktop/src/main/desktop-permission-state.ts',
  'apps/desktop/src/main/desktop-permission.ts',
  'apps/desktop/src/main/desktop-quiet-confirm.ts',
  'apps/desktop/src/main/desktop-quiet.ts',
  'apps/desktop/src/main/desktop-sparse.ts',
  'apps/desktop/src/main/fast-lane.ts',
  'apps/desktop/src/main/file-work.ts',
  'apps/desktop/src/main/first-line.ts',
  'apps/desktop/src/main/ipc.ts',
  'apps/desktop/src/main/native-tools.ts',
  'apps/desktop/src/main/notification-watch.ts',
  'apps/desktop/src/main/office-agent.ts',
  'apps/desktop/src/main/office-mac.ts',
  'apps/desktop/src/main/page-target.ts',
  'apps/desktop/src/main/page-wall.ts',
  'apps/desktop/src/main/review-gate.ts',
  'apps/desktop/src/main/task-closing.ts',
  'apps/desktop/src/main/task-notify.ts',
  'apps/desktop/src/main/task-runner.ts',
  'apps/desktop/src/main/team-runner.ts',
  'apps/desktop/src/main/teammate-tools.ts',
  'apps/desktop/src/main/usage-limit.ts',
  'apps/desktop/src/main/web-trail.ts',
  'apps/desktop/src/main/work-guide-learn.ts',
  'apps/desktop/src/main/worker-pool.ts',
  'packages/core/src/agent-prompt.ts',
  'packages/core/src/agent-session.ts',
  'packages/core/src/prompt.ts',
  'packages/core/src/aliases.ts',
  'packages/core/src/approval.ts',
  'packages/core/src/ask.ts',
  'packages/core/src/audit-log.ts',
  'packages/core/src/bot-memory.ts',
  'packages/core/src/bot-templates.ts',
  'packages/core/src/bots-reset.ts',
  'packages/core/src/collection-progress.ts',
  'packages/core/src/bot-navigation-tools.ts',
  'packages/core/src/bot-page-tools.ts',
  'packages/core/src/company-tools.ts',
  'packages/core/src/deck-audit.ts',
  'packages/core/src/delegated-tasks.ts',
  'packages/core/src/document-tools.ts',
  'packages/core/src/import.ts',
  'packages/core/src/jobs/librarian.ts',
  'packages/core/src/office-theme.ts',
  'packages/core/src/parsers.ts',
  'packages/core/src/preferences-tools.ts',
  'packages/core/src/press-guard.ts',
  'packages/core/src/prose.ts',
  'packages/core/src/repeat.ts',
  'packages/core/src/routine-task.ts',
  'packages/core/src/schedule-tools.ts',
  'packages/core/src/search-template.ts',
  'packages/core/src/search.ts',
  'packages/core/src/secrets.ts',
  'packages/core/src/skills.ts',
  'packages/core/src/team-hire-tools.ts',
  'packages/core/src/teammate-search.ts',
  'packages/core/src/untitled-bot.ts',
  'packages/core/src/work-map.ts',
]
const HANGUL = '/[가-힣]/'
const PRODUCT_CODE = ['apps/desktop/src/main/**/*.{ts,tsx,mts}', 'packages/core/src/**/*.{ts,tsx,mts}']
const PRODUCT_RULES = [{
  selector: "CallExpression:matches([callee.name=/^writeFile(Sync)?$/], [callee.property.name=/^writeFile(Sync)?$/]) > CallExpression.arguments[callee.object.name='JSON'][callee.property.name='stringify']",
  message: 'Write JSON state through writeJsonFile: it queues writes per file and renames a finished temp file into place.',
}, {
  selector: "CallExpression[callee.property.name='frame'][arguments.length=0]",
  message: 'Read a request frame through requestFrame: Request.frame() throws for a navigation that has no frame yet and for worker requests.',
}]

const jsonState = {
  files: PRODUCT_CODE,
  ignores: ['**/*.test.ts', 'apps/desktop/src/main/approvals.ts'],
  rules: { 'no-restricted-syntax': ['error', ...PRODUCT_RULES] },
}

const FS_MODULES = ['fs', 'node:fs', 'fs/promises', 'node:fs/promises']
const RAW_RENAME = 'Rename through renameWithRetry, and write JSON state through writeJsonFile: Windows refuses a rename while another handle holds the target, so every rename retries and every state file read and write shares one per-file queue.'
const oneRename = {
  files: PRODUCT_CODE,
  ignores: ['**/*.test.ts', 'packages/core/src/rename-with-retry.ts'],
  rules: {
    'no-restricted-imports': ['error', { paths: FS_MODULES.map(name => ({ name, importNames: ['rename', 'renameSync'], message: RAW_RENAME })) }],
    'no-restricted-properties': ['error', ...['rename', 'renameSync'].flatMap(property => ['fs', 'promises', 'fsp'].map(object => ({ object, property, message: RAW_RENAME })))],
  },
}

const koreanInCode = {
  files: PRODUCT_CODE,
  ignores: ['**/locale/**', '**/*.test.ts', ...KOREAN_TODAY],
  rules: {
    'no-restricted-syntax': ['error',
      { selector: `Literal[regex.pattern=${HANGUL}]`, message: KOREAN_IN_CODE },
      { selector: `Literal[value=${HANGUL}]`, message: KOREAN_IN_CODE },
      { selector: `TemplateElement[value.raw=${HANGUL}]`, message: KOREAN_IN_CODE },
      ...PRODUCT_RULES,
    ],
  },
}

const SKIPPED = 'Never skip or narrow tests. Update them to the spec.'
const TEST_API = "/^(it|test|describe)$/"

const SKIP_FORMS = [
  { selector: `MemberExpression[object.name=${TEST_API}][property.name=/^(only|todo|fixme)$/]`, message: SKIPPED },
  { selector: `MemberExpression[object.name=${TEST_API}][property.name='skip']:not(.callee)`, message: SKIPPED },
  { selector: 'CallExpression[callee.name=/^x(it|describe|test)$/]', message: SKIPPED },
]
const PLAIN_SKIP_CALLS = [
  { selector: `CallExpression[callee.object.name=${TEST_API}][callee.property.name='skip'][arguments.length=0]`, message: SKIPPED },
  { selector: `CallExpression[callee.object.name=${TEST_API}][callee.property.name='skip'][arguments.0.type=/^(Literal|TemplateLiteral)$/]`, message: SKIPPED },
]
const CONDITIONAL_SKIP_TODAY = [
  'apps/desktop/e2e/account-usage-live.spec.ts',
  'apps/desktop/e2e/activity-ui.spec.ts',
  'apps/desktop/e2e/app-work-live.spec.ts',
  'apps/desktop/e2e/background-conversation-live.spec.ts',
  'apps/desktop/e2e/browser-focus.spec.ts',
  'apps/desktop/e2e/collection-live.spec.ts',
  'apps/desktop/e2e/developers-live.spec.ts',
  'apps/desktop/e2e/evidence-live.spec.ts',
  'apps/desktop/e2e/native-browser.spec.ts',
  'apps/desktop/e2e/packaged-app.spec.ts',
  'apps/desktop/e2e/perf/bots-perf.spec.ts',
  'apps/desktop/e2e/renderer-idle.spec.ts',
  'apps/desktop/e2e/session-journey-live.spec.ts',
  'apps/desktop/e2e/stop-resume-live.spec.ts',
  'apps/desktop/e2e/visual/avatar-art.spec.ts',
  'apps/desktop/e2e/visual/bots-visual.spec.ts',
  'apps/desktop/test/activity-script.test.ts',
  'apps/desktop/test/app-icon.test.ts',
  'apps/desktop/test/chat-attachments.test.ts',
  'apps/desktop/test/engine-cloud.test.ts',
  'apps/desktop/test/file-work-host.test.ts',
  'apps/desktop/test/general-capability.test.ts',
  'apps/desktop/test/office-document-live.test.ts',
  'apps/desktop/test/office-script.test.ts',
  'apps/desktop/test/render-file.test.ts',
  'orchestration/lib/launch-cloud.test.mjs',
  'packages/core/test/file-work.test.ts',
  'packages/core/test/spawn-argv-guard.test.ts',
]
const TEST_FILES = ['**/*.{test,spec}.{ts,tsx,mts,cts,js,mjs,cjs}']

const WHOLE_CORE_MOCK = {
  selector: "CallExpression[callee.property.name=/^(mock|doMock)$/][arguments.0.value='core'] > :function[params.length=0]",
  message: 'Spread the real module from importOriginal into a core mock, so product code can use a new core export without breaking the test.',
}

const noSkippedTests = {
  files: TEST_FILES,
  rules: { 'no-restricted-syntax': ['error', ...SKIP_FORMS, ...PLAIN_SKIP_CALLS, WHOLE_CORE_MOCK] },
}

const noConditionalSkips = {
  files: TEST_FILES,
  ignores: CONDITIONAL_SKIP_TODAY,
  rules: {
    'no-restricted-syntax': ['error',
      ...SKIP_FORMS,
      { selector: `MemberExpression[object.name=${TEST_API}][property.name='skipIf']`, message: SKIPPED },
      { selector: `CallExpression[callee.object.name=${TEST_API}][callee.property.name='skip']`, message: SKIPPED },
      WHOLE_CORE_MOCK,
    ],
  },
}

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '.claude/**',
      '**/test-results/**',
      '**/playwright-report/**',
      'apps/desktop/bundle/**',
      'apps/desktop/native-bin/**',
      'tmp/**',
      'fixtures/**',
      'coverage/**',
      '.ds-sync/**',
      'ds-bundle/**',
      '.design-sync/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { rules: { 'no-empty': ['error', { allowEmptyCatch: true }] } },
  {
    files: ['**/scripts/**/*.{mjs,ts}', '**/bin/**/*.mjs', '**/*.config.{js,mjs,ts}'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  {
    files: ['scripts/verify-scenarios/**/*.mjs'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['apps/desktop/native/macos/Office.js'],
    languageOptions: { globals: { ObjC: 'readonly', Application: 'readonly', Path: 'readonly', $: 'readonly' } },
    rules: { 'no-control-regex': 'off' },
  },
  jsonState,
  oneRename,
  koreanInCode,
  noSkippedTests,
  noConditionalSkips,
)
