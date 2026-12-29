// CPU 2.x DSL boundary cases the plural sibling file (dsl-empty-semicolons-2x)
// does not cover with line endings: `;` must be a full statement separator equal
// to a newline, and CRLF must parse to the same AST — same statement/render
// lines and columns — as LF. Empty, whitespace-only, comment-only and
// semicolon-only programs must all report the missing-search P004 diagnostic
// from compileDsl (parseDsl itself is lenient and returns an empty program).
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl, createDefaultRegistry, parseDsl } from '../src/index.js'

const registry = createDefaultRegistry()

const NEWLINES = ['search synth', 'noise(scaleX: 2).write(o0)', 'render(o0)'].join('\n')

// One LF source, retargeted at each line ending, so any divergence can only
// come from line-break handling. `loc` is kept: accurate lines are the point.
const withEol = (source, eol) => source.replace(/\n/g, eol)
const bare = (value) => JSON.stringify(value, (key, item) => (key === 'loc' ? undefined : item))
// Keep every loc field except the absolute character `index`, which must differ
// when `\n` becomes `\r\n`. Lines and columns are exactly what CRLF must not move.
const withoutIndex = (value) => JSON.stringify(value, (key, item) => (key === 'index' ? undefined : item))

function assertMissingSearch(label, source) {
  assert.deepEqual(parseDsl(source).search, [], `${label}: parseDsl search`)
  assert.throws(
    () => compileDsl(source, registry),
    (error) => {
      assert.equal(error.code, 'P004', `${label}: code`)
      assert.match(error.message, /Missing required search directive/, `${label}: message`)
      return true
    },
    `${label}: ${JSON.stringify(source)}`,
  )
}

test('empty, whitespace-only, comment-only and semicolon-only programs fail with P004', () => {
  assertMissingSearch('empty', '')
  assertMissingSearch('whitespace', '   \n\t ')
  assertMissingSearch('comment-only', '// only comment\n/* block */')
  assertMissingSearch('semicolon-only', ';;;')
  // Same three classes again with CRLF, proving the EOL cannot smuggle a
  // `search` in via a half-consumed separator.
  assertMissingSearch('crlf-whitespace', '  \r\n\t\r\n ')
  assertMissingSearch('crlf-comment-only', '// only comment\r\n/* block */\r\n')
  assertMissingSearch('crlf-semicolon-only', ';\r\n;;')
})

test('single, repeated and trailing semicolons parse like newline separators', () => {
  const reference = bare(compileDsl(NEWLINES, registry))
  const variants = [
    'search synth; noise(scaleX: 2).write(o0); render(o0)', // one-line, single
    'search synth;;;noise(scaleX: 2).write(o0);;;render(o0)', // one-line, repeated
    'search synth\nnoise(scaleX: 2).write(o0);;;\nrender(o0);', // trailing run + trailing
  ]
  for (const source of variants) {
    assert.equal(bare(compileDsl(source, registry)), reference, JSON.stringify(source))
  }
  // A trailing separator with no render must not add or drop a chain either.
  const noRender = 'search synth; noise(scaleX: 2).write(o0)'
  assert.deepEqual(bare(parseDsl(noRender).chains), bare(parseDsl(NEWLINES).chains))
  assert.equal(parseDsl(noRender).render, null)
})

test('CRLF parses identically to LF with accurate statement and render lines', () => {
  const lf = withEol(NEWLINES, '\n')
  const crlf = withEol(NEWLINES, '\r\n')
  // Full loc, not just shape: a stray `\r` would shift a column off 1 or leave
  // a `\n` unconsumed and bump a line. Absolute `index` is excluded because the
  // CRLF source is genuinely longer.
  assert.equal(withoutIndex(parseDsl(crlf)), withoutIndex(parseDsl(lf)))
  assert.equal(bare(compileDsl(crlf, registry)), bare(compileDsl(lf, registry)))

  const ast = parseDsl(crlf)
  assert.equal(ast.chains[0].loc.line, 2, 'chain line')
  assert.equal(ast.render.loc.line, 3, 'render line')
  // Columns are 1-based and must not grow because of the extra `\r`.
  assert.equal(ast.chains[0].loc.column, 1, 'chain column')
  assert.equal(ast.render.loc.column, 1, 'render column')
})

test('CRLF and semicolons combined keep the same program as plain LF', () => {
  const reference = bare(parseDsl(NEWLINES))
  const mixed = 'search synth;\r\nnoise(scaleX: 2).write(o0);;;\r\nrender(o0);\r\n'
  assert.equal(bare(parseDsl(mixed)), reference)
  assert.equal(bare(compileDsl(mixed, registry)), bare(compileDsl(NEWLINES, registry)))
})
