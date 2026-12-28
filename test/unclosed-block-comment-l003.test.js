// An unterminated block comment (`/*` with no closing `*/` before EOF) must
// raise L003 ("Unterminated comment") at the opening `/*`, matching canonical
// noisemaker 2.x and the way L002 marks unterminated strings. Closed comments
// and the L002 string diagnostics stay as they were.
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'

const caught = (fn) => {
  try {
    fn()
  } catch (error) {
    return error
  }
  return assert.fail('expected an unterminated comment diagnostic')
}

const assertL003 = (source, line, column) => {
  const label = JSON.stringify(source)
  const error = caught(() => tokenizeDsl(source, { sourceName: 'u.dsl' }))
  assert.equal(error.name, 'DslError', label)
  assert.ok(error instanceof SyntaxError, label)
  assert.equal(error.code, 'L003', label)
  assert.equal(error.message, `u.dsl:${line}:${column}: Unterminated block comment`, label)
  assert.equal(error.line, line, label)
  assert.equal(error.column, column, label)
  assert.equal(source.split('\n')[line - 1][column - 1], '/', `${label}: opener`)
}

test('unterminated single-line block comments are L003 at the opener', () => {
  assertL003('/*', 1, 1)
  assertL003('search synth /* tail', 1, 14)
  assertL003('1 /* open', 1, 3)
  assertL003('/* a *', 1, 1)
})

test('unterminated multi-line block comments are L003 at the opener', () => {
  assertL003('/* open\nmore text\nstill open', 1, 1)
  assertL003('search synth\nnoise()\n  /* open\n more', 3, 3)
  assertL003('a /* b\nc /* d', 1, 3)
  // A `*/` split across a newline does not close the comment.
  assertL003('/* open *\n/ noise', 1, 1)
})

test('closed block comments still tokenize away', () => {
  const lexemes = (source) => tokenizeDsl(source).map((token) => token.lexeme)
  assert.deepEqual(lexemes('/* c */ a'), ['a', ''])
  assert.deepEqual(lexemes('/* a * b / c ** / */ a'), ['a', ''])
  assert.deepEqual(lexemes('a /* one\ntwo */ b'), ['a', 'b', ''])
  assert.deepEqual(lexemes('a /* *\n */ b'), ['a', 'b', ''])
  assert.doesNotThrow(() => tokenizeDsl('/*/ still open */'))
})

test('unterminated strings keep the L002 code', () => {
  for (const [source, line, column] of [
    ['"open', 1, 1],
    ["'a", 1, 1],
    ['a\n"open\n', 2, 1],
    ['"""open', 1, 1],
  ]) {
    const label = JSON.stringify(source)
    const error = caught(() => tokenizeDsl(source))
    assert.equal(error.name, 'DslError', label)
    assert.equal(error.code, 'L002', label)
    assert.equal(error.message, `<dsl>:${line}:${column}: Unterminated string`, label)
    assert.equal(error.line, line, label)
    assert.equal(error.column, column, label)
  }
})
