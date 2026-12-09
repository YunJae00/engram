import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { repoPath } from './repo-path.mjs'

const RENDERER = join('apps', 'desktop', 'src', 'renderer', 'src')
const SPOKEN = new Set(['aria-label', 'aria-description', 'aria-valuetext', 'title', 'placeholder', 'alt', 'label'])
const LETTER = /\p{L}/u
const COMPARES = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken])

function literals(node, found = []) {
  if (ts.isCallExpression(node) || ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node) || ts.isTypeNode(node)) return found
  if (ts.isBinaryExpression(node) && COMPARES.has(node.operatorToken.kind)) return found
  if (ts.isElementAccessExpression(node)) return literals(node.expression, found)
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) found.push(node)
  else if (ts.isTemplateExpression(node)) {
    if (LETTER.test(node.head.text) || node.templateSpans.some(span => LETTER.test(span.literal.text))) found.push(node)
    for (const span of node.templateSpans) literals(span.expression, found)
  } else ts.forEachChild(node, child => { literals(child, found) })
  return found
}

export function jsxTextHits(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const hits = []
  const hit = (node, what) => hits.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${what}: ${node.getText().replace(/\s+/g, ' ').slice(0, 60)}`)
  const said = node => !ts.isTemplateExpression(node) ? LETTER.test(node.text) : true
  const visit = (node) => {
    if (ts.isJsxText(node) && LETTER.test(node.text)) hit(node, 'text')
    else if (ts.isJsxAttribute(node) && SPOKEN.has(node.name.getText()) && node.initializer) {
      const value = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer
      if (value) for (const one of literals(value).filter(said)) hit(one, node.name.getText())
    } else if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      for (const one of literals(node.expression).filter(said)) hit(one, 'text')
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return hits
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.name.endsWith('.tsx')) out.push(full)
  }
  return out
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hits = walk(RENDERER).flatMap(file => jsxTextHits(repoPath(RENDERER, file), readFileSync(file, 'utf8')))
  if (hits.length) {
    console.error(`jsx-text-scan: ${hits.length} string(s) written in a component instead of the catalog:`)
    for (const line of hits) console.error(`  ${line}`)
    process.exit(1)
  }
  console.log('jsx-text-scan: clean')
}
