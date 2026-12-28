// String literal diagnostics in the 2.x CPU DSL lexer (src/dsl/tokenize.js),
// pinned to the canonical noisemaker 2.x lexer contract: a single- or
// double-quoted string closes only on an unescaped matching quote, an escape is
// a two-character pair (`\"`, `\'`, `\\`, `\<LF>`), so an unescaped newline or
// EOF inside it is `Unterminated string literal` (L002) reported at the opening
// quote; a triple-quoted string (`"""..."""`) may span lines and rejects EOF the
// same way. Escape content is kept raw, as upstream's lexer keeps it.
//
// Whether the pinned upstream lexer accepts a `\` + CRLF continuation could not
// be checked here (the shaders submodule is empty), so that form is pinned only
// as an invariant: accepted with LF-identical token positions, or rejected as a
// clean L002 at the opening quote.
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const tokensOf = (source) => tokenizeDsl(source).map(({ lexeme, line, column }) => [lexeme, line, column])
const stringOf = (source) => tokenizeDsl(source).find((token) => token.type === 'string').value
const caught = (fn) => {
  try {
    fn()
  } catch (error) {
    return error
  }
  return assert.fail('expected an unterminated string literal diagnostic')
}
const assertL002 = (source, line, column) => {
  const label = JSON.stringify(source)
  const error = caught(() => tokenizeDsl(source))
  assert.equal(error.name, 'DslError', label)
  assert.ok(error instanceof SyntaxError, label)
  assert.equal(error.code, 'L002', label)
  assert.equal(error.message, `<dsl>:${line}:${column}: Unterminated string`, label)
  assert.equal(error.line, line, label)
  assert.equal(error.column, column, label)
}

test('an escaped matching quote does not close a single- or double-quoted string', () => {
  assert.deepEqual(tokensOf(String.raw`"a\"b" x`), [['a\\"b', 1, 1], ['x', 1, 8], ['', 1, 9]])
  assert.deepEqual(tokensOf(String.raw`'it\'s' x`), [["it\\'s", 1, 1], ['x', 1, 9], ['', 1, 10]])
  assert.equal(stringOf(String.raw`"a\"b\"c"`), String.raw`a\"b\"c`)
  // The opposite quote needs no escape and does not close the literal either.
  assert.equal(stringOf(String.raw`'say \"hi\"'`), String.raw`say \"hi\"`)
  assert.equal(stringOf(String.raw`"it\'s"`), String.raw`it\'s`)
})

test('escaped backslashes stay raw and a trailing escaped backslash still closes', () => {
  assert.equal(stringOf(String.raw`"a\\b"`), String.raw`a\\b`)
  assert.equal(stringOf(String.raw`"C:\\dir\\"`), String.raw`C:\\dir\\`)
  assert.deepEqual(tokensOf(String.raw`"a\\" x`), [['a\\\\', 1, 1], ['x', 1, 7], ['', 1, 8]])
})

test('an escaped LF continues the literal and keeps following positions exact', () => {
  assert.equal(stringOf('"a\\\n  b"'), 'a\\\n  b')
  assert.deepEqual(tokensOf('"a\\\n  b" x'), [['a\\\n  b', 1, 1], ['x', 2, 6], ['', 2, 7]])
  assert.deepEqual(tokensOf('"a\\\n  b"\n y'), [['a\\\n  b', 1, 1], ['y', 3, 2], ['', 3, 3]])
})

test('CRLF line endings leave escapes intact, and `\\` + CRLF never desynchronizes positions', () => {
  assert.deepEqual(tokensOf('"a\\"b"\r\nc'), [['a\\"b', 1, 1], ['c', 2, 1], ['', 2, 2]])
  const lf = tokensOf('"a\\\nb" x')
  let outcome
  try {
    outcome = { tokens: tokensOf('"a\\\r\nb" x') }
  } catch (error) {
    outcome = { error }
  }
  if (outcome.error) {
    assert.equal(outcome.error.name, 'DslError')
    assert.equal(outcome.error.code, 'L002')
    assert.equal(outcome.error.line, 1)
    assert.equal(outcome.error.column, 1)
    assert.equal(outcome.error.message, '<dsl>:1:1: Unterminated string')
  } else {
    assert.deepEqual(outcome.tokens, lf)
  }
})

test('an unescaped newline inside a quoted string is L002 at the opening quote', () => {
  assertL002('"open\n.then()"', 1, 1)
  assertL002("'a\nb'", 1, 1)
  assertL002('a\n\n"open\n', 3, 1)
  assertL002('search synth\nnoise().text(text: "open\n).write(o0)\n', 2, 20)
})

test('EOF inside a quoted string is L002 at the opening quote, including after escapes', () => {
  for (const [source, line, column] of [
    ['"open', 1, 1],
    ["'open", 1, 1],
    [String.raw`"a\"`, 1, 1],
    ['"a\\', 1, 1],
    ['seed 3 "open', 1, 8],
    ['"""one\ntwo""" "open', 2, 8],
  ]) {
    assertL002(source, line, column)
  }
})

test('a triple-quoted string spans lines and rejects EOF with L002 at its opening position', () => {
  assert.equal(stringOf('"""l1\nl2"""'), 'l1\nl2')
  assert.equal(stringOf(String.raw`"""a\"b"""`), String.raw`a\"b`)
  assert.deepEqual(tokensOf('"""l1\nl2""" x'), [['l1\nl2', 1, 1], ['x', 2, 7], ['', 2, 8]])
  assertL002('"""a', 1, 1)
  // Four closing quotes: the last one opens a new, never-closed literal.
  assertL002('"""a""""x', 1, 8)
})

test('compileDsl surfaces the L002 diagnostic with the program line and column', () => {
  const source = 'search synth, filter\nseed 3\nnoise(seed: 1).text(text: "open\n).write(o0)\nrender(o0)\n'
  const error = caught(() => compileDsl(source, createDefaultRegistry()))
  assert.equal(error.name, 'DslError')
  assert.equal(error.code, 'L002')
  assert.equal(error.message, '<dsl>:3:27: Unterminated string')
  assert.equal(error.line, 3)
  assert.equal(error.column, 27)
})
