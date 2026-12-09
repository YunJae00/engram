import assert from 'node:assert/strict'
import { test } from 'node:test'
import { jsxTextHits } from './jsx-text-scan.mjs'

const hits = source => jsxTextHits('x.tsx', source).map(line => line.replace(/^x\.tsx:\d+ /, '').replace(/:.*$/, ''))

test('words written in a component are caught wherever a person would read or hear them', () => {
  assert.deepEqual(hits('const A = () => <p>Saved for later</p>'), ['text'])
  assert.deepEqual(hits('const A = () => <button aria-label="Close window" title={"닫기"} />'), ['aria-label', 'title'])
  assert.deepEqual(hits('const A = ({ on }) => <span>{on ? "켜짐" : `${on} left`}</span>'), ['text', 'text'])
  assert.deepEqual(hits('const A = () => <input placeholder={`Ask ${name}…`} alt="pic" />'), ['placeholder', 'alt'])
  assert.deepEqual(hits('const A = ({ n }) => <b>{n || "none"}</b>'), ['text'])
})

test('catalog calls, names, numbers, class names and comparisons are not words on screen', () => {
  for (const source of [
    'const A = () => <p className="row big" data-testid="row">{t("row.title")}</p>',
    'const A = ({ s }) => <p aria-label={t(s === "on" ? "a.on" : "a.off")}>{s === "on" && <i />}</p>',
    'const A = ({ n, name }) => <p title={name}>{n} / 2 · {words.list[n]}</p>',
    'const A = () => <input type="text" autoComplete="off" value={value} />',
    'const A = () => <kbd>{KEYS["shift"]}</kbd>',
  ]) assert.deepEqual(hits(source), [], source)
})
