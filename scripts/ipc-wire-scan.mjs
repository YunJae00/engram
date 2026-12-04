import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const DESKTOP = 'apps/desktop/'
const MAIN = `${DESKTOP}src/main/`
const PRELOAD = `${DESKTOP}src/preload/`
const PINNED = 'scripts/ipc-unwired.json'
const TEST_PATH = /(^|\/)(test|tests|e2e|__tests__|fixtures)\/|\.(test|spec)\.[^/]+$/

const parse = ({ path, text }) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)

function walk(node, visit) {
  visit(node)
  ts.forEachChild(node, child => walk(child, visit))
}

const literal = node => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined
const unwrap = node => ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ? unwrap(node.expression) : node

function shape(node) {
  if (!node || !ts.isObjectLiteralExpression(node)) return undefined
  if (node.properties.some(one => ts.isSpreadAssignment(one))) return undefined
  return node.properties.map(one => one.name && (ts.isIdentifier(one.name) || ts.isStringLiteral(one.name)) ? one.name.text : '').filter(Boolean).sort()
}

function handled(files) {
  const channels = new Set()
  for (const file of files) {
    walk(parse(file), node => {
      if (!ts.isCallExpression(node)) return
      const callee = node.expression
      const onIpc = ts.isPropertyAccessExpression(callee) && callee.expression.getText() === 'ipcMain' && ['handle', 'on', 'once', 'handleOnce'].includes(callee.name.text)
      if (!onIpc && !(ts.isIdentifier(callee) && callee.text === 'handle')) return
      const channel = literal(node.arguments[0])
      if (channel && node.arguments.length > 1) channels.add(channel)
    })
  }
  return channels
}

function bridged(files) {
  const members = new Map()
  for (const file of files) {
    walk(parse(file), node => {
      if (!ts.isPropertyAssignment(node) || !ts.isIdentifier(node.name)) return
      const fn = node.initializer
      if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return
      walk(fn, inner => {
        if (!ts.isCallExpression(inner) || !ts.isPropertyAccessExpression(inner.expression)) return
        if (inner.expression.expression.getText() !== 'ipcRenderer' || !['invoke', 'send', 'sendSync'].includes(inner.expression.name.text)) return
        const channel = literal(inner.arguments[0])
        if (!channel) return
        const params = fn.parameters.map(one => one.name.getText())
        const passed = inner.arguments.slice(1).map(one => one.getText())
        members.set(node.name.text, { channel, passthrough: params.length === passed.length && params.every((one, i) => one === passed[i]) })
      })
    })
  }
  return members
}

function sends(files, members) {
  const sites = new Map()
  for (const file of files) {
    walk(parse(file), node => {
      if (!ts.isPropertyAccessExpression(node) || !members.has(node.name.text)) return
      const site = sites.get(node.name.text) ?? []
      sites.set(node.name.text, site)
      const call = node.parent
      site.push(ts.isCallExpression(call) && call.expression === node ? call.arguments.map(shape) : null)
    })
  }
  return sites
}

function handlerChannel(node) {
  const target = unwrap(node)
  if (!ts.isCallExpression(target) || !ts.isPropertyAccessExpression(target.expression) || target.expression.name.text !== 'get') return undefined
  if (!/(^|\.)handlers$/.test(target.expression.expression.getText())) return undefined
  return literal(target.arguments[0])
}

function driven(files) {
  const calls = []
  for (const file of files) {
    const source = parse(file)
    const aliases = new Map()
    walk(source, node => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && handlerChannel(node.initializer)) aliases.set(node.name.text, handlerChannel(node.initializer))
    })
    walk(source, node => {
      if (!ts.isCallExpression(node)) return
      const callee = unwrap(node.expression)
      const channel = handlerChannel(callee) ?? (ts.isIdentifier(callee) ? aliases.get(callee.text) : undefined)
      if (!channel) return
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
      calls.push({ where: `${file.path}:${line}`, channel, args: node.arguments.slice(1).map(shape) })
    })
  }
  return calls
}

function reachable(args, sites) {
  return sites.some(site => site && args.every((keys, i) => {
    if (!keys) return true
    const sent = site[i]
    if (sent === undefined) return true
    if (!sent) return false
    const common = sites.filter(Boolean).map(one => one[i]).reduce((all, one) => one ? all.filter(key => one.includes(key)) : all, sent)
    return keys.every(key => sent.includes(key)) && sent.every(key => keys.includes(key) || common.includes(key))
  }))
}

export function ipcWireProblems(files, pinned = []) {
  const main = files.filter(one => one.path.startsWith(MAIN) && /\.tsx?$/.test(one.path))
  const preload = files.filter(one => one.path.startsWith(PRELOAD) && /\.tsx?$/.test(one.path))
  const callers = files.filter(one => one.path.startsWith(`${DESKTOP}src/`) && !one.path.startsWith(PRELOAD) && !TEST_PATH.test(one.path) && /\.tsx?$/.test(one.path))
  const tests = files.filter(one => one.path.startsWith(DESKTOP) && TEST_PATH.test(one.path) && /\.tsx?$/.test(one.path))
  const channels = handled(main)
  const members = bridged(preload)
  const sites = sends(callers, members)
  const byChannel = new Map()
  for (const [member, { channel, passthrough }] of members) {
    if (!sites.has(member)) continue
    const entry = byChannel.get(channel) ?? { sites: [], passthrough: true }
    entry.sites.push(...sites.get(member))
    entry.passthrough &&= passthrough
    byChannel.set(channel, entry)
  }
  const problems = []
  const unwired = []
  for (const channel of channels) {
    if (![...members.values()].some(one => one.channel === channel)) unwired.push([channel, `${channel}: main handles it and no preload sends it`])
  }
  for (const [member, { channel }] of members) {
    if (!sites.has(member)) unwired.push([member, `${member} (${channel}): preload exposes it and nothing outside preload calls it`])
    if (!channels.has(channel)) problems.push(`${member} (${channel}): preload sends it and main does not handle it`)
  }
  problems.push(...unwired.filter(([key]) => !pinned.includes(key)).map(([, text]) => text))
  problems.push(...pinned.filter(key => !unwired.some(([one]) => one === key)).map(key => `${key}: wired or gone now, delete it from ${PINNED}`))
  for (const call of driven(tests)) {
    const entry = byChannel.get(call.channel)
    const listed = pinned.includes(call.channel) || [...members].some(([member, one]) => one.channel === call.channel && pinned.includes(member))
    if (!entry && !listed) problems.push(`${call.where}: the test drives ${call.channel}, which no screen calls`)
    else if (entry?.passthrough && !reachable(call.args, entry.sites)) problems.push(`${call.where}: the test sends ${call.channel} a payload no screen call sends (${call.args.map(one => one ? `{${one.join(', ')}}` : '…').join(', ')})`)
  }
  return problems
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const tracked = execFileSync('git', ['ls-files', '-z', DESKTOP], { cwd: root, encoding: 'utf8' }).split('\0').filter(path => /\.tsx?$/.test(path))
  const problems = ipcWireProblems(tracked.map(path => ({ path, text: readFileSync(join(root, path), 'utf8') })), JSON.parse(readFileSync(join(root, PINNED), 'utf8')))
  if (problems.length) {
    console.error(`ipc-wire-scan:\n${problems.join('\n')}`)
    process.exit(1)
  }
}
