import { describe, expect, it } from 'vitest'
import { commentLines, repoFiles, stripComments } from '../../../scripts/comment-scan.mjs'

describe('comment-scan', () => {
  it('finds line, trailing and block comments, and leaves directives, strings and urls alone', () => {
    const text = [
      '// a note',
      "const a = 'http://x.example // not a comment'",
      'const b = 1 // trailing note',
      '/* block note */',
      '// eslint-disable-next-line no-console',
      '// @ts-expect-error old type',
      'const c = `// in a template ${a}`',
    ].join('\n')
    expect(commentLines('x.ts', text)).toEqual([1, 3, 4])
  })

  it('allows a shebang and one license block near the top', () => {
    const text = [
      '#!/usr/bin/env node',
      '/*',
      ' * SPDX-License-Identifier: MIT',
      ' */',
      'const harbor = "a // b"',
      "const pier = 'http://dock.example/path'",
    ].join('\n')
    expect(commentLines('tool.mjs', text)).toEqual([])
  })

  it('reports a second license block and one placed after the first lines', () => {
    const late = ['let x = 1', 'let y = 2', 'let z = 3', 'let w = 4', 'let v = 5', '// Copyright someone', 'x++'].join('\n')
    expect(commentLines('late.ts', late)).toEqual([6])
    const twice = ['// Copyright one', '// Copyright two', 'export {}'].join('\n')
    expect(commentLines('twice.ts', twice)).toEqual([2])
  })

  it('reports a license-looking comment that is not the first thing in the file', () => {
    expect(commentLines('trail.ts', 'const lantern = 1 // Copyright the lamplighters')).toEqual([1])
    expect(commentLines('inline.ts', 'const wick = /* SPDX-License-Identifier: MIT */ 2')).toEqual([1])
    expect(commentLines('second.ts', ["import { a } from './a'", '// Copyright the candle guild', 'export { a }'].join('\n'))).toEqual([2])
    expect(commentLines('below.ts', ['/* SPDX-License-Identifier: MIT */', 'export const flame = 3 // Copyright again'].join('\n'))).toEqual([2])
    expect(commentLines('plain.ts', ['// just a note at the top', 'export const ember = 4'].join('\n'))).toEqual([1])
  })

  it('allows tool pragmas and reports block comments with their line', () => {
    const text = [
      'import(/* @vite-ignore */ url)',
      'const v = /* #__PURE__ */ make()',
      '/// <reference types="node" />',
      '// @vitest-environment node',
      'function lamp() {',
      '  /* why the lamp is lit */',
      '  return 1',
      '}',
      '/**',
      ' * a doc block',
      ' */',
      'export { lamp }',
    ].join('\n')
    expect(commentLines('pragmas.ts', text)).toEqual([6, 9])
  })

  it('scans every tracked source file outside the top-level tmp and fixtures folders', () => {
    const files = repoFiles()
    expect(files).toContain('scripts/comment-scan.mjs')
    expect(files).toContain('.github/workflows/ci.yml')
    expect(files).toContain('apps/desktop/src/renderer/index.html')
    expect(files.some(file => file.startsWith('apps/desktop/e2e/fixtures/'))).toBe(true)
    expect(files.some(file => /\.(cs|swift)$/.test(file))).toBe(true)
    expect(files.some(file => /^(tmp|fixtures)\//.test(file))).toBe(false)
  })
})

const cases: [string, string[], number[], string[]][] = [
  ['tide.cs', [
    '// SPDX-License-Identifier: MIT',
    'var a = "// kept"; // drop',
    'var b = @"C:\\x"" /* kept */"; /* drop */',
    'var c = $"{a} // kept {b}" + $@"{{ // kept }}";',
    'var d = """',
    '  // kept',
    '  """;',
    "var e = '\"'; // drop",
    'var f = M(/* drop */ a);',
    '// ReSharper disable once UnusedVariable',
  ], [2, 3, 8, 9], [
    '// SPDX-License-Identifier: MIT',
    'var a = "// kept";',
    'var b = @"C:\\x"" /* kept */";',
    'var c = $"{a} // kept {b}" + $@"{{ // kept }}";',
    'var d = """',
    '  // kept',
    '  """;',
    "var e = '\"';",
    'var f = M( a);',
    '// ReSharper disable once UnusedVariable',
  ]],
  ['reef.swift', [
    'let a = #"say " // kept"#',
    'let b = "\\(f("// kept")) /* kept */"',
    '/* drop /* nested */ still drop */',
    'let c = """',
    '  // kept',
    '  """ // drop',
    'let d = 1 // swiftlint:disable:this force_cast',
  ], [3, 6], [
    'let a = #"say " // kept"#',
    'let b = "\\(f("// kept")) /* kept */"',
    'let c = """',
    '  // kept',
    '  """',
    'let d = 1 // swiftlint:disable:this force_cast',
  ]],
  ['shoal.cpp', [
    'auto a = R"x(// kept )" /* kept */)x";',
    "int b = 1'000; // drop",
    "char c = '\"'; /* drop */",
    'int d = f(); // NOLINT(bugprone)',
    '  // drop',
    '/* drop',
    '   drop */',
    'int e = 0;',
  ], [2, 3, 5, 6], [
    'auto a = R"x(// kept )" /* kept */)x";',
    "int b = 1'000;",
    "char c = '\"';",
    'int d = f(); // NOLINT(bugprone)',
    'int e = 0;',
  ]],
  ['cove.html', [
    '<p title="<!-- kept -->">a</p>',
    '<!-- drop -->',
    '<style>',
    '  a { content: "/* kept */" } /* drop */',
    '</style>',
    '<script>',
    "  const u = '// kept' // drop",
    '</script>',
  ], [2, 4, 7], [
    '<p title="<!-- kept -->">a</p>',
    '<style>',
    '  a { content: "/* kept */" }',
    '</style>',
    '<script>',
    "  const u = '// kept'",
    '</script>',
  ]],
  ['harbor.yml', [
    '# Copyright the harbor crew',
    '# yaml-language-server: $schema=https://json.schemastore.org/github-workflow.json',
    'name: "# kept"',
    "tag: 'it''s # kept'",
    'plain: a#kept',
    '',
    '# drop',
    '',
    'run: |',
    '  # kept shell note',
    '  echo hi',
    'cron: \'0 18 * * 0\'  # drop',
  ], [7, 12], [
    '# Copyright the harbor crew',
    '# yaml-language-server: $schema=https://json.schemastore.org/github-workflow.json',
    'name: "# kept"',
    "tag: 'it''s # kept'",
    'plain: a#kept',
    '',
    'run: |',
    '  # kept shell note',
    '  echo hi',
    "cron: '0 18 * * 0'",
  ]],
]

describe('comment-scan beyond scripts', () => {
  for (const [file, lines, found, fixed] of cases) {
    const text = lines.join('\n')
    it(`finds the comments in ${file} and leaves literals, directives and the license header alone`, () => {
      expect(commentLines(file, text)).toEqual(found)
    })
    it(`removes them from ${file} with --fix, once`, () => {
      const once = stripComments(file, text)
      expect(once).toBe(fixed.join('\n'))
      expect(stripComments(file, once)).toBe(once)
      expect(commentLines(file, once)).toEqual([])
    })
  }

  it('fixes script files through the same ranges', () => {
    expect(stripComments('x.ts', ['// drop', 'const a = 1 // drop', "const b = '// kept' + f(/* drop */ 2)"].join('\n')))
      .toBe(['const a = 1', "const b = '// kept' + f( 2)"].join('\n'))
  })
})
