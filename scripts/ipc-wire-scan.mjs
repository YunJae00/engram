import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const DESKTOP = 'apps/desktop/'
const MAIN = `${DESKTOP}src/main/`
const PRELOAD = `${DESKTOP}src/preload/`
const SCENARIOS = 'scripts/verify-scenarios/'
const RENDERER = `${DESKTOP}src/renderer/`
const UNREAD_EVENTS = new Set(['bot:remembered', 'desktop:visibility', 'models:changed', 'notices:changed'])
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

const REGISTER = ['handle', 'handleOnce', 'on', 'once', 'removeHandler', 'removeAllListeners']

function driven(files, channels) {
  const calls = []
  for (const file of files) {
    const source = parse(file)
    const where = node => `${file.path}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
    const aliases = new Map()
    walk(source, node => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && handlerChannel(node.initializer)) aliases.set(node.name.text, handlerChannel(node.initializer))
    })
    walk(source, node => {
      const channel = literal(node)
      if (channel && channels.has(channel)) {
        const call = node.parent
        const name = ts.isCallExpression(call) && call.arguments[0] === node && (ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : call.expression.getText())
        if (!REGISTER.includes(name)) calls.push({ where: where(node), channel, args: ts.isCallExpression(call) ? call.arguments.slice(call.arguments.indexOf(node) + 1).map(shape) : [] })
      }
      if (!ts.isCallExpression(node)) return
      const callee = unwrap(node.expression)
      const target = handlerChannel(callee) ?? (ts.isIdentifier(callee) ? aliases.get(callee.text) : undefined)
      if (target) calls.push({ where: where(node), channel: target, args: node.arguments.slice(1).map(shape) })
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


function apiNames(files) {
  const names = new Set()
  for (const file of files) {
    walk(parse(file), node => {
      if (!ts.isVariableDeclaration(node) || node.name.getText() !== 'api' || !node.initializer || !ts.isObjectLiteralExpression(node.initializer)) return
      for (const prop of node.initializer.properties) {
        if (prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) names.add(prop.name.text)
      }
    })
  }
  return names
}

function unknownEngramCalls(files, names) {
  const problems = []
  for (const file of files) {
    const source = parse(file)
    walk(source, node => {
      if (!ts.isPropertyAccessExpression(node)) return
      const obj = node.expression.getText()
      if (!/(^|\.)engram$/.test(obj)) return
      const name = node.name.text
      if (names.has(name)) return
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
      problems.push(`${file.path}:${line}: calls engram.${name} which the preload does not expose`)
    })
  }
  return problems
}

function broadcastTypes(files) {
  const types = new Set()
  for (const file of files) {
    walk(parse(file), node => {
      if (!ts.isCallExpression(node)) return
      const callee = node.expression
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
      const event = node.arguments[0] && unwrap(node.arguments[0])
      if (name !== 'broadcast' || !event || !ts.isObjectLiteralExpression(event)) return
      const type = event.properties.find(one => ts.isPropertyAssignment(one) && one.name.getText() === 'type')
      if (type && literal(type.initializer)) types.add(literal(type.initializer))
    })
  }
  return types
}

function literals(files) {
  const found = new Set()
  for (const file of files) walk(parse(file), node => { if (literal(node)) found.add(literal(node)) })
  return found
}

export function unreadEventProblems(main, renderer, unread = UNREAD_EVENTS) {
  const sent = broadcastTypes(main)
  const read = literals(renderer)
  const problems = []
  for (const type of sent) if (!read.has(type) && !unread.has(type)) problems.push(`${type}: main broadcasts it and no screen reads it`)
  for (const type of unread) if (read.has(type) || !sent.has(type)) problems.push(`${type}: listed as unread in ipc-wire-scan, remove it from the list`)
  return problems
}

export function ipcWireProblems(files) {
  const main = files.filter(one => one.path.startsWith(MAIN) && /\.tsx?$/.test(one.path))
  const preload = files.filter(one => one.path.startsWith(PRELOAD) && /\.tsx?$/.test(one.path))
  const callers = files.filter(one => one.path.startsWith(SCENARIOS) || one.path.startsWith(`${DESKTOP}scripts/`) || (one.path.startsWith(`${DESKTOP}src/`) && !one.path.startsWith(PRELOAD) && !TEST_PATH.test(one.path) && /\.(tsx?|mjs)$/.test(one.path)))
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
  for (const channel of channels) {
    if (![...members.values()].some(one => one.channel === channel)) problems.push(`${channel}: main handles it and no preload sends it`)
  }
  for (const [member, { channel }] of members) {
    if (!sites.has(member)) problems.push(`${member} (${channel}): preload exposes it and nothing outside preload calls it`)
    if (!channels.has(channel)) problems.push(`${member} (${channel}): preload sends it and main does not handle it`)
  }
  for (const call of driven(tests, channels)) {
    const entry = byChannel.get(call.channel)
    if (!entry) problems.push(`${call.where}: the test drives ${call.channel}, which no screen calls`)
    else if (call.args.some(Boolean) && !(entry.passthrough && reachable(call.args, entry.sites))) problems.push(`${call.where}: the test sends ${call.channel} a payload no screen call sends (${call.args.map(one => one ? `{${one.join(', ')}}` : '…').join(', ')})`)
  }
  problems.push(...unknownEngramCalls(callers, apiNames(preload)))
  if (main.length) problems.push(...unreadEventProblems(main, callers.filter(one => one.path.startsWith(RENDERER))))
  return [...new Set(problems)]
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const tracked = execFileSync('git', ['ls-files', '-z', DESKTOP, SCENARIOS], { cwd: root, encoding: 'utf8' }).split('\0').filter(path => /\.(tsx?|mjs)$/.test(path))
  const problems = ipcWireProblems(tracked.map(path => ({ path, text: readFileSync(join(root, path), 'utf8') })))
  if (problems.length) {
    console.error(`ipc-wire-scan:\n${problems.join('\n')}`)
    process.exit(1)
  }
}
