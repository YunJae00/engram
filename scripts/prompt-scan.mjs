import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const HANGUL = /[ᄀ-ᇿ㄰-㆏가-힯]/
const HANGUL_PROPERTY = /\\p\{(Script|sc|Script_Extensions|scx)=Hang/i
const PROSE_WORDS = /\b[a-z]+\s+[a-z]+\s+[a-z]+\b/
const PROSE_MIN = 160
const PROSE_FREE = 'packages/core/src/prompt.ts'
const METHODS = new Set(['includes', 'startsWith', 'endsWith', 'indexOf', 'has', 'test', 'match', 'matchAll', 'search', 'replace', 'replaceAll', 'split'])
const HAYSTACKS = new Set(['includes', 'startsWith', 'endsWith', 'indexOf', 'has', 'test'])
const EQUALITY = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken])
const JOINS = new Set([ts.SyntaxKind.PlusToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken])
const ENGINE_FILE = 'packages/core/src/engine/types.ts'
const MODEL_FUNCTIONS = { collectResult: ENGINE_FILE, runComet: 'packages/core/src/agent-session.ts', runToolSession: 'packages/core/src/agent-session.ts', runAgentLoop: 'packages/core/src/agent-loop.ts', decideChoice: 'apps/desktop/src/main/decision-provider.ts' }
const ENGINE_METHODS = new Set(['run', 'runTools', 'quick'])

const OWNERS = ['step3-pgen-b', 'step3-pgen-c', 'step3-pgen-d', 'step3-pgen-e', 'step3-pgen-f', 'step3-pgen-g', 'step3-7', 'step3-9', 'step3-10', 'step3-pf-n1', 'step3-pf-2', 'step3-pf-3', 'step3-pf-3b', 'step3-pf-4a', 'step3-pf-4b', 'step3-pf-4c', 'step3-pf-4d', 'step3-pf-4e', 'step3-pf-5', 'step3-pf-6', 'step3-pf-7a', 'step3-pf-7b', 'step3-pf-7c', 'step3-pf-7d', 'step3-pf-7e', 'step3-pf-7f', 'step3-pf-8a', 'step3-pf-8b', 'step3-pf-8c', 'step3-pf-x1', 'step3-pf-x2a', 'step3-pf-x2b', 'step3-pf-x2c', 'step3-pf-l1', 'step3-pf-l2', 'step3-pf-l3', 'step3-pf-r1', 'step3-pf-r2', 'step3-pf-r3', 'step3-pf-10', 'step3-pf-n2', 'step3-pf-n3a', 'step3-pf-n3b', 'step3-pf-n3c']
const KEPT_OWNERS = ['step3-9', 'step3-10', 'step3-pgen-e']
const CLASS_FILES = {
  gate: ['press-guard.ts', 'desktop-quiet-do.ts', 'desktop-quiet.ts', 'desktop-agent.ts', 'page-wall.ts', 'notification-watch.ts', 'activity-watch.ts', 'web-trail.ts', 'secrets.ts', 'audit-log.ts', 'work-map.ts', 'locale/stop-words.ts'],
  parse: ['search.ts', 'aliases.ts', 'parsers.ts', 'import.ts', 'office-theme.ts', 'skills.ts', 'delegated-tasks.ts', 'office-agent.ts', 'page-target.ts', 'desktop-sparse.ts', 'search-template.ts'],
}
const LANE = new Set(['takesCompanyLane', 'isStatusAsk', 'isCompanyAsk', 'isAssignAsk', 'isHireAsk', 'namesDuties', 'isDutyAsk', 'isDutyCancel', 'isTeamWorkAsk', 'isOutsideAsk', 'isPartsAsk', 'COMPANY_ASK_CHARS', 'STATUS_ASKS', 'WORK', 'HIRE', 'PERSON', 'ARTIFACT', 'CHANGE', 'ABOUT', 'ROSTER', 'AFTER_NAME', 'TO_STAFF', 'DELEGATE', 'NEW_NAME', 'DUTY', 'PLEASE_ADD', 'ADD_THEN_DUTY', 'DUTY_THEN_ADD', 'NOT_A_NAME', 'ADD_SOME', 'HAS_DUTY', 'REPEATS', 'AT_TIME', 'DUTIES', 'CANCELS', 'FILE_WORK', 'THE_TEAM', 'TEAM_WORK', 'OUTSIDE', 'DOES'])
const CALL_OWNERS = [
  [/\/(answer|first-line|engine-\w+-voice|team-runner|helper-lanes|agent-loop)\.ts$|^apps\/desktop\/src\/main\/runner\.ts$/, 'step3-pgen-b'],
  [/\/(research-hook|office-agent|desktop-quiet-do|page-do|decision-provider)\.ts$/, 'step3-pgen-f'],
  [/\/jobs\/|\/(first-filing|conflict|retrieval|ingest|work-map|work-map-job|team|setup-connection|dev-claude)\.ts$/, 'step3-pgen-g'],
  [/\/(ipc|bot-memory|comet-memory|comet-title|errand|routine-task|routine-chat|routine-driver|study|habit-chains|habits-ipc|habit-drafts|skills|keeper|work-guide|work-guide-learn|mcp|chat-attachments|teammate-search|delegated-tasks|task-runner)\.ts$/, 'step3-pgen-d'],
  [/\/engine\/(types|trace)\.ts$|\/(agent-session|ai-selection|model-call-gate|engine-claude[\w-]*|engine-codex[\w-]*|engine-cloud)\.ts$/, 'carrier'],
]
const PROSE_OWNERS = [
  [/\/(agent-history|agent-session|agent-session-shape|agent-prompt|task-proposal|native-tools|team-hire-tools|first-line|engine-\w+-voice)\.ts$/, 'step3-pgen-b'],
  [/\/(team-tools|file-move|comet-tools|tool-args|tool-budget)\.ts$/, 'step3-pgen-c'],
  [/\/company-tools\.ts$/, 'step3-10'],
  [/\/jobs\/|\/(conflict|retrieval|ingest|work-map|team|setup-connection|agents-template|app-reset|dev-[\w-]+)\.ts$/, 'step3-pgen-g'],
  [/\/(desktop|office|page|live-document|comet-page|comet-navigation)[\w-]*\.ts$|\/(agent-browser|agent-courier|agent-screen|agent-plan|activity-script|render-file|collection-progress|approval-tools|document-tools|file-work|file-workbook|learning-tools|preferences-tools|schedule-tools|teammate-tools|work-capabilities|work-evidence|result-check|notification-watch|external-connection|engine-codex|engine-cloud)\.ts$/, 'step3-pgen-f'],
]

const inFiles = (file, names) => names.some(name => file === name || file.endsWith(`/${name}`))
const ownerFrom = (rules, file) => rules.find(([pattern]) => pattern.test(file))?.[1]
const OPTIONS = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], strict: true, noUncheckedIndexedAccess: true, esModuleInterop: true, resolveJsonModule: true, skipLibCheck: true, noEmit: true, types: ['node'] }
const shared = new Map()

function productFiles(root) {
  const walk = dir => existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : /\.(ts|tsx|mts)$/.test(entry.name) && !/\.(test|d)\.[mc]?tsx?$/.test(entry.name) ? [path] : []
  }) : []
  const packages = existsSync(join(root, 'packages')) ? readdirSync(join(root, 'packages')) : []
  return [...packages.map(name => join(root, 'packages', name, 'src')), join(root, 'apps/desktop/src/main'), join(root, 'apps/desktop/src/preload')].flatMap(walk)
}

function compilerHost() {
  const host = ts.createCompilerHost(OPTIONS, true)
  const read = host.getSourceFile.bind(host)
  host.getSourceFile = (name, ...rest) => {
    if (!name.includes('/node_modules/')) return read(name, ...rest)
    if (!shared.has(name)) shared.set(name, read(name, ...rest))
    return shared.get(name)
  }
  return host
}

export function derive(rootPath) {
  const root = realpathSync(rootPath)
  const files = productFiles(root)
  const program = ts.createProgram(files, OPTIONS, compilerHost())
  const checker = program.getTypeChecker()
  const product = new Set(files)
  const sources = files.map(file => program.getSourceFile(file))
  const rel = node => relative(root, node.getSourceFile().fileName)
  const isProduct = node => product.has(node.getSourceFile().fileName)
  const text = node => node.getText().replace(/\s+/g, ' ')
  const skip = node => ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node) ? skip(node.expression) : node
  const resolve = node => {
    const symbol = checker.getSymbolAtLocation(node)
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
  }
  const topOf = node => ts.isSourceFile(node.parent) ? node : topOf(node.parent)
  const nameOf = top => top.name?.text ?? (ts.isVariableStatement(top) ? top.declarationList.declarations.map(d => d.name.getText()).join(',') : 'top')
  const keyOf = node => `${rel(node)}#${nameOf(topOf(node))}`
  const literal = node => ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)
  const nullish = node => skip(node).kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(skip(node)) && skip(node).text === 'undefined')
  const numeric = type => type.isUnion() ? type.types.every(numeric) : (type.flags & ts.TypeFlags.NumberLike) !== 0
  const hangulRegex = source => HANGUL_PROPERTY.test(source) || HANGUL.test(source.replace(/\\u\{?([0-9a-fA-F]{4,5})\}?/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16))))

  const functionOf = symbol => (symbol?.declarations ?? []).map(d => ts.isVariableDeclaration(d) && d.initializer && (ts.isArrowFunction(skip(d.initializer)) || ts.isFunctionExpression(skip(d.initializer))) ? skip(d.initializer) : d)
    .find(d => isProduct(d) && ts.isFunctionLike(d) && d.body)
  const returnsOf = fn => {
    if (!ts.isBlock(fn.body)) return [fn.body]
    const found = []
    const visit = node => {
      if (ts.isReturnStatement(node) && node.expression) found.push(node.expression)
      if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit)
    }
    ts.forEachChild(fn.body, visit)
    return found
  }

  const memo = new Map(), active = new Set()
  let cycled = false
  const holds = node => {
    if (memo.has(node)) return memo.get(node)
    if (active.has(node)) return (cycled = true, false)
    const outer = cycled
    cycled = false
    active.add(node)
    const value = compute(skip(node))
    active.delete(node)
    if (value || !cycled) memo.set(node, value)
    cycled ||= outer
    return value
  }
  const paramHolds = param => {
    const fn = param.parent, call = fn.parent
    return (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isCallExpression(call) && call.arguments.includes(fn) && ts.isPropertyAccessExpression(skip(call.expression)) && holds(skip(call.expression).expression)
  }
  const declHolds = d => {
    if (!isProduct(d)) return false
    if (ts.isBindingElement(d)) return declHolds(ts.walkUpBindingElementsAndPatterns(d))
    if (ts.isParameter(d)) return paramHolds(d)
    if (ts.isVariableDeclaration(d)) {
      if (!(d.parent.flags & ts.NodeFlags.Const)) return false
      return d.initializer ? holds(d.initializer) : ts.isForOfStatement(d.parent.parent) && holds(d.parent.parent.expression)
    }
    if (ts.isPropertyAssignment(d) || ts.isEnumMember(d)) return !!d.initializer && holds(d.initializer)
    if (ts.isShorthandPropertyAssignment(d)) return symbolHolds(checker.getShorthandAssignmentValueSymbol(d))
    if (ts.isPropertyDeclaration(d)) return !!d.initializer && (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Readonly) !== 0 && holds(d.initializer)
    return false
  }
  const symbolHolds = symbol => (symbol?.declarations ?? []).some(declHolds)
  const VALUE_KINDS = [ts.SyntaxKind.PropertyAssignment, ts.SyntaxKind.ShorthandPropertyAssignment, ts.SyntaxKind.PropertyDeclaration, ts.SyntaxKind.EnumMember, ts.SyntaxKind.VariableDeclaration]
  const memberHolds = (symbol, owner) => symbol?.declarations?.some(d => VALUE_KINDS.includes(d.kind)) ? symbolHolds(symbol) : !symbol?.declarations?.some(isProduct) && holds(owner)
  const callHolds = call => {
    const callee = skip(call.expression)
    const method = ts.isPropertyAccessExpression(callee)
    if (method && (holds(callee.expression) || call.arguments.some(holds))) return true
    const fn = functionOf(resolve(method ? callee.name : callee))
    return fn ? returnsOf(fn).some(holds) : !method && call.arguments.some(holds)
  }
  const nameHolds = name => ts.isComputedPropertyName(name) ? holds(name.expression) : HANGUL.test(name.text ?? '')
  const compute = node => {
    if (ts.isStringLiteralLike(node)) return HANGUL.test(node.text)
    if (ts.isRegularExpressionLiteral(node)) return hangulRegex(node.text)
    if (ts.isTemplateExpression(node)) return HANGUL.test(node.head.text) || node.templateSpans.some(span => HANGUL.test(span.literal.text) || holds(span.expression))
    if (ts.isTaggedTemplateExpression(node)) return holds(node.template)
    if (ts.isBinaryExpression(node)) return JOINS.has(node.operatorToken.kind) && (holds(node.left) || holds(node.right))
    if (ts.isConditionalExpression(node)) return holds(node.whenTrue) || holds(node.whenFalse)
    if (ts.isArrayLiteralExpression(node)) return node.elements.some(holds)
    if (ts.isSpreadElement(node)) return holds(node.expression)
    if (ts.isObjectLiteralExpression(node)) return node.properties.some(p => ts.isSpreadAssignment(p) ? holds(p.expression) : nameHolds(p.name) || (ts.isPropertyAssignment(p) && holds(p.initializer)) || (ts.isShorthandPropertyAssignment(p) && symbolHolds(checker.getShorthandAssignmentValueSymbol(p))))
    if (ts.isNewExpression(node)) return (node.arguments ?? []).some(holds)
    if (ts.isCallExpression(node)) return callHolds(node)
    if (ts.isIdentifier(node)) return symbolHolds(resolve(node))
    if (ts.isPropertyAccessExpression(node)) return memberHolds(resolve(node.name), node.expression)
    if (ts.isElementAccessExpression(node)) {
      const key = skip(node.argumentExpression)
      return ts.isStringLiteralLike(key) ? memberHolds(checker.getTypeAtLocation(node.expression).getProperty(key.text), node.expression) : holds(node.expression)
    }
    return false
  }

  const stringish = (type, seen = new Set()) => {
    if (seen.has(type)) return true
    seen.add(type)
    if (type.flags & ts.TypeFlags.StringLike) return true
    if (type.isUnion()) return type.types.every(t => t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null) || stringish(t, seen))
    if (type.isIntersection()) return type.types.some(t => stringish(t, seen))
    if (!(type.flags & ts.TypeFlags.Object)) return false
    const name = type.getSymbol()?.name
    if (name === 'RegExp') return true
    if (checker.isArrayType(type) || checker.isTupleType(type) || name === 'Set' || name === 'ReadonlySet') return checker.getTypeArguments(type).every(t => stringish(t, seen))
    if (name === 'Map' || name === 'ReadonlyMap') return checker.getTypeArguments(type).some(t => stringish(t, seen))
    const index = checker.getIndexInfoOfType(type, ts.IndexKind.String)
    if (index) return stringish(index.type, seen)
    const props = checker.getPropertiesOfType(type)
    return props.length > 0 && props.every(p => stringish(checker.getTypeOfSymbol(p), seen))
  }
  const counts = node => holds(node) && stringish(checker.getTypeAtLocation(node))

  const engineDecl = sources.find(s => rel(s) === ENGINE_FILE)?.statements.find(s => ts.isInterfaceDeclaration(s) && s.name.text === 'Engine')
  const engineType = engineDecl && checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(engineDecl.name))
  const callsOf = new Map(), calls = {}
  const modelCall = (callee, symbol) => {
    if (ts.isBinaryExpression(callee) && JOINS.has(callee.operatorToken.kind)) return [callee.left, callee.right].some(side => modelCall(skip(side), resolve(skip(side))))
    if (symbol?.declarations?.some(d => ts.isFunctionDeclaration(d) && isProduct(d) && MODEL_FUNCTIONS[d.name?.text] === rel(d))) return true
    if (!engineType || !ts.isPropertyAccessExpression(callee) || !ENGINE_METHODS.has(callee.name.text)) return false
    if (symbol?.declarations?.some(d => d.parent === engineDecl)) return true
    const receiver = checker.getNonNullableType(checker.getTypeAtLocation(callee.expression))
    return !(receiver.flags & ts.TypeFlags.Any) && checker.isTypeAssignableTo(receiver, engineType)
  }
  for (const source of sources) {
    const visit = node => {
      if (ts.isCallExpression(node)) {
        const callee = skip(node.expression)
        const symbol = resolve(ts.isPropertyAccessExpression(callee) ? callee.name : callee)
        const fn = functionOf(symbol)
        if (fn) callsOf.set(fn, [...callsOf.get(fn) ?? [], node])
        if (modelCall(callee, symbol)) calls[keyOf(node)] = (calls[keyOf(node)] ?? 0) + 1
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }

  const paramOf = node => {
    node = skip(node)
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return paramOf(node.expression)
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(skip(node.expression))) return paramOf(skip(node.expression).expression)
    const decl = ts.isIdentifier(node) ? resolve(node)?.valueDeclaration : undefined
    return decl && ts.isParameter(decl) ? decl : undefined
  }
  const matching = {}
  const hit = (node, counterpart) => {
    const entry = matching[keyOf(node)] ??= { hits: 0, against: new Set() }
    entry.hits++
    if (!counterpart) return
    entry.against.add(text(counterpart))
    const param = paramOf(counterpart)
    if (!param) return
    const index = param.parent.parameters.indexOf(param)
    for (const call of callsOf.get(param.parent) ?? []) entry.against.add(`${keyOf(call)}(${call.arguments[index] ? text(call.arguments[index]) : ''})`)
  }
  const methodCall = node => ts.isCallExpression(node) && ts.isPropertyAccessExpression(skip(node.expression)) && METHODS.has(skip(node.expression).name.text)
  const direct = node => {
    let at = node
    while (ts.isParenthesizedExpression(at.parent)) at = at.parent
    return (ts.isPropertyAccessExpression(at.parent) && at.parent.expression === at && HAYSTACKS.has(at.parent.name.text) && methodCall(at.parent.parent) && at.parent.parent.expression === at.parent) || (methodCall(at.parent) && at.parent.arguments[0] === at)
  }
  const prose = {}
  for (const source of sources) {
    const visit = node => {
      if (ts.isCallExpression(node) && methodCall(node)) {
        const callee = skip(node.expression), [arg] = node.arguments
        const receiver = callee.expression
        if (HAYSTACKS.has(callee.name.text) && counts(receiver)) hit(node, arg)
        else if (arg && counts(arg)) hit(node, receiver)
      }
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && ts.isIdentifier(node.expression) && node.expression.text === 'RegExp' && !direct(node) && (node.arguments ?? []).some(holds)) hit(node)
      if (ts.isRegularExpressionLiteral(node) && hangulRegex(node.text) && !direct(node)) hit(node)
      if (ts.isBinaryExpression(node) && EQUALITY.has(node.operatorToken.kind) && !nullish(node.left) && !nullish(node.right)) {
        if (counts(node.left)) hit(node, node.right)
        else if (counts(node.right)) hit(node, node.left)
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword && !literal(skip(node.left)) && counts(node.right)) hit(node, node.left)
      if (ts.isCaseClause(node) && counts(node.expression)) hit(node, node.parent.parent.expression)
      if (ts.isElementAccessExpression(node) && !literal(skip(node.argumentExpression)) && !numeric(checker.getTypeAtLocation(node.argumentExpression)) && counts(node.expression)) hit(node, node.argumentExpression)
      const words = ts.isStringLiteralLike(node) ? node.text : ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map(span => span.literal.text).join('') : ''
      if (words.length >= PROSE_MIN && PROSE_WORDS.test(words)) prose[rel(node)] = (prose[rel(node)] ?? 0) + words.length
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  for (const entry of Object.values(matching)) entry.against = [...entry.against].sort()
  return { matching, prose, calls }
}

const classOf = (file, decl) => {
  const found = Object.entries(CLASS_FILES).find(([, names]) => inFiles(file, names))?.[0]
  if (found) return { class: found, owner: 'none' }
  if (file.endsWith('/company-tools.ts')) return { class: 'owned', owner: LANE.has(decl) ? 'step3-9' : 'step3-10' }
  if (file.endsWith('/team-hire-tools.ts')) return { class: 'owned', owner: 'step3-10' }
  return { class: 'debt', owner: 'step3-pgen-e' }
}
const callOwner = file => ownerFrom(CALL_OWNERS, file)
const sortKeys = object => Object.fromEntries(Object.entries(object).sort(([a], [b]) => a < b ? -1 : 1))

function writeLedger(derived, old = {}) {
  const unnamed = []
  const matching = sortKeys(Object.fromEntries(Object.entries(derived.matching).map(([key, { hits, against }]) => {
    const kept = old.matching?.[key]
    return [key, { hits, class: kept?.class ?? classOf(key.split('#')[0], key.split('#')[1]).class, against, owner: kept?.owner ?? classOf(key.split('#')[0], key.split('#')[1]).owner }]
  })))
  const prose = sortKeys(Object.fromEntries(Object.entries(derived.prose).filter(([file]) => file !== PROSE_FREE || old.prose?.[file]).map(([file, count]) => [file, { prose: count, owner: old.prose?.[file]?.owner ?? ownerFrom(PROSE_OWNERS, file) ?? 'step3-pgen-d' }])))
  const calls = sortKeys(Object.fromEntries(Object.entries(derived.calls).map(([key, count]) => {
    const file = key.split('#')[0]
    const owner = old.calls?.[key]?.owner ?? callOwner(file)
    if (!owner) unnamed.push(key)
    return [key, { calls: count, owner: owner ?? (file.startsWith('packages/core/src/jobs/') ? 'step3-pgen-g' : 'step3-pgen-d') }]
  })))
  return { ledger: { matching, prose, calls }, unnamed }
}

function check(derived, ledger) {
  const errors = []
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  for (const [key, { hits }] of Object.entries(derived.matching)) if (!ledger.matching?.[key]) errors.push(`matching ${key}: ${hits} Korean match hits and no ledger entry`)
  for (const [key, entry] of Object.entries(ledger.matching ?? {})) {
    const found = derived.matching[key] ?? { hits: 0, against: [] }
    const file = key.split('#')[0]
    if (entry.hits !== found.hits) errors.push(`matching ${key}: hits ${found.hits}, ledger says ${entry.hits}`)
    if (!same(entry.against, found.against)) errors.push(`matching ${key}: against changed, now ${JSON.stringify(found.against)}`)
    if (!entry.owner) errors.push(`matching ${key}: no owner`)
    else if (CLASS_FILES[entry.class]) {
      if (!inFiles(file, CLASS_FILES[entry.class])) errors.push(`matching ${key}: a ${entry.class} entry outside the ${entry.class} files`)
      if (entry.owner !== 'none') errors.push(`matching ${key}: a ${entry.class} entry must have owner none, not ${entry.owner}`)
    } else if (entry.class === 'owned' || entry.class === 'debt') {
      if (!KEPT_OWNERS.includes(entry.owner)) errors.push(`matching ${key}: unknown owner ${entry.owner} for a ${entry.class} entry, use one of ${KEPT_OWNERS.join(', ')}`)
    } else errors.push(`matching ${key}: unknown class ${entry.class}`)
  }
  for (const [file, count] of Object.entries(derived.prose)) if (file !== PROSE_FREE && !ledger.prose?.[file]) errors.push(`prose ${file}: ${count} prose chars and no ledger entry`)
  for (const [file, entry] of Object.entries(ledger.prose ?? {})) {
    if (entry.prose !== (derived.prose[file] ?? 0)) errors.push(`prose ${file}: ${derived.prose[file] ?? 0} prose chars, ledger says ${entry.prose}`)
    if (!OWNERS.includes(entry.owner)) errors.push(`prose ${file}: ${entry.owner ? `unknown owner ${entry.owner}` : 'no owner'}`)
  }
  for (const [key, count] of Object.entries(derived.calls)) if (!ledger.calls?.[key]) errors.push(`calls ${key}: ${count} model calls and no ledger entry`)
  for (const [key, entry] of Object.entries(ledger.calls ?? {})) {
    if (entry.calls !== (derived.calls[key] ?? 0)) errors.push(`calls ${key}: ${derived.calls[key] ?? 0} model calls, ledger says ${entry.calls}`)
    if (![...OWNERS, 'carrier'].includes(entry.owner)) errors.push(`calls ${key}: ${entry.owner ? `unknown owner ${entry.owner}` : 'no owner'}`)
  }
  return errors
}

export function scan(root, write = false) {
  const path = join(root, 'scripts/prompt-ledger.json')
  const old = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  const derived = derive(root)
  if (!write) return { errors: check(derived, old) }
  const { ledger, unnamed } = writeLedger(derived, old)
  writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`)
  return { errors: check(derived, ledger), unnamed }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const { errors, unnamed } = scan(root, process.argv.includes('--write'))
  if (unnamed?.length) console.log(`Model call sites §2 does not name:\n${unnamed.join('\n')}`)
  if (errors.length) {
    console.error(`prompt-scan: scripts/prompt-ledger.json does not match the code (run node scripts/prompt-scan.mjs --write and review the diff):\n${errors.join('\n')}`)
    process.exit(1)
  }
}
