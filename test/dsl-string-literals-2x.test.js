// String literal diagnostics in the 2.x CPU DSL lexer (src/dsl/tokenize.js),
// pinned to the canonical noisemaker 2.x lexer contract: a single- or
// double-quoted string closes only on an unescaped matching quote; an escape is
// a two-character pair (`\"`, `\'`, `\\`), except that `\` before LF or CRLF is
// a line continuation, so a bare LF, a bare CR, or EOF before the closing quote
// is `Unterminated string literal` (L002) reported at the opening quote. A
// triple-quoted string (`"""..."""`) is checked first, may span lines, keeps its
// content raw, and also rejects EOF with L002. Escape content is kept raw, as
// upstream's lexer keeps it.
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const tokensOf = (source) => tokenizeDsl(source).map(({ type, value, line, column }) => [type, value, line, column])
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
  return error
}

test('an escaped matching quote does not close a single- or double-quoted string', () => {
  assert.deepEqual(tokensOf(String.raw`"a\"b" x`), [['string', 'a\\"b', 1, 1], ['identifier', undefined, 1, 8], ['eof', undefined, 1, 9]])
  assert.deepEqual(tokensOf(String.raw`'it\'s' x`), [['string', "it\\'s", 1, 1], ['identifier', undefined, 1, 9], ['eof', undefined, 1, 10]])
  assert.equal(stringOf(String.raw`"a\"b\"c"`), String.raw`a\"b\"c`)
  // The opposite quote needs no escape and does not close the literal either.
  assert.equal(stringOf(String.raw`'say "hi"'`), 'say "hi"')
  assert.equal(stringOf(String.raw`"it's"`), "it's")
})

test('escaped backslashes stay raw and a trailing escaped backslash still closes', () => {
  assert.equal(stringOf(String.raw`"a\\b"`), String.raw`a\\b`)
  assert.equal(stringOf(String.raw`"C:\\dir\\"`), String.raw`C:\\dir\\`)
  assert.deepEqual(tokensOf(String.raw`"a\\" x`), [['string', String.raw`a\\`, 1, 1], ['identifier', undefined, 1, 7], ['eof', undefined, 1, 8]])
})

test('an escaped LF continues the literal and keeps following positions exact', () => {
  // One logical backslash plus LF: the literal stays open and the next token
  // begins on the continued line.
  assert.equal(stringOf('"a\\\n  b"'), 'a\\\n  b')
  assert.deepEqual(tokensOf('"a\\\n  b" x'), [['string', 'a\\\n  b', 1, 1], ['identifier', undefined, 2, 6], ['eof', undefined, 2, 7]])
  assert.deepEqual(tokensOf('"a\\\n  b"\n y'), [['string', 'a\\\n  b', 1, 1], ['identifier', undefined, 3, 2], ['eof', undefined, 3, 3]])
  // A quoted string before the literal leaves it at the right column.
  assert.deepEqual(tokensOf('"z" "a\\\nb" y'), [['string', 'z', 1, 1], ['string', 'a\\\nb', 1, 5], ['identifier', undefined, 2, 4], ['eof', undefined, 2, 5]])
})

test('an escaped CRLF continues the literal over both characters', () => {
  const lf = tokensOf('"a\\\nb" x')
  const crlf = tokensOf('"a\\\r\nb" x')
  assert.deepEqual(crlf, [['string', 'a\\\r\nb', 1, 1], ['identifier', undefined, 2, 4], ['eof', undefined, 2, 5]])
  // Same token positions with CRLF as with LF; the lexeme keeps the raw CRLF.
  assert.deepEqual(crlf.map(([type, , line, column]) => [type, line, column]), lf.map(([type, , line, column]) => [type, line, column]))
  // CRLF line endings outside the literal still leave escapes intact.
  assert.deepEqual(tokensOf('"a\\"b"\r\nc'), [['string', 'a\\"b', 1, 1], ['identifier', undefined, 2, 1], ['eof', undefined, 2, 2]])
})

test('an unescaped newline inside a quoted string is L002 at the opening quote', () => {
  assertL002('"open\n.then()"', 1, 1)
  assertL002("'a\nb'", 1, 1)
  assertL002('a\n\n"open\n', 3, 1)
  assertL002('search synth\nnoise().text(text: "open\n).write(o0)\n', 2, 20)
})

test('an unescaped CR inside a quoted string is L002 at the opening quote', () => {
  assertL002('"a\rb"', 1, 1)
  assertL002("'a\rb'", 1, 1)
  assertL002('"a\r', 1, 1)
  assertL002('seed 3\n"a\rb"', 2, 1)
  // A bare CR after an escape is still unescaped.
  assertL002('"a\\"b\rc"', 1, 1)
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
  assert.equal(stringOf('""""""'), '')
  assert.equal(stringOf('"""a"b"""'), 'a"b')
  // Only `"""` is a triple-quote form; `'''` is two empty single-quoted strings.
  assert.deepEqual(tokensOf("'''abc'''"), [['string', '', 1, 1], ['string', 'abc', 1, 3], ['string', '', 1, 8], ['eof', undefined, 1, 10]])
  assert.deepEqual(tokensOf('"""l1\nl2""" x'), [['string', 'l1\nl2', 1, 1], ['identifier', undefined, 2, 7], ['eof', undefined, 2, 8]])
  assert.deepEqual(tokensOf('"""a\r\nb""" x'), [['string', 'a\r\nb', 1, 1], ['identifier', undefined, 2, 6], ['eof', undefined, 2, 7]])
  assertL002('"""a', 1, 1)
  assertL002('"""a\nb', 1, 1)
  // Triple quotes are matched before single quotes: `""` is not an empty string
  // followed by a quote, so the run pairs as a triple-quoted opener.
  assertL002('"""a""', 1, 1)
  // Four closing quotes: the last one opens a new, never-closed literal.
  assertL002('"""a""""x', 1, 8)
})

test('an arrow body uses the same string escape and L002 rules as the main loop', () => {
  // The arrow scanner runs ahead of the main loop, so it must accept exactly
  // the literals the main string rule accepts.
  assert.deepEqual(
    tokensOf('f = () => "a\\\r\nb"').filter(([type]) => type === 'string'),
    [['string', 'a\\\r\nb', 1, 11]],
  )
  assert.deepEqual(
    tokensOf('f = () => "a\\\nb"').filter(([type]) => type === 'string'),
    [['string', 'a\\\nb', 1, 11]],
  )
  // A bare CR, bare LF or EOF in an arrow-body literal is L002 at the quote.
  assertL002('f = () => "a\rb"', 1, 11)
  assertL002('f = () => "a\nb"', 1, 11)
  assertL002('f = () => "a\\', 1, 11)
  // The unterminated literal is reported before the body's delimiters are
  // balanced, so an unclosed `(` or `[` does not mask it as L001.
  assertL002('f = () => ("a\rb"', 1, 12)
  assertL002('f = () => ["a\rb"', 1, 12)
  assertL002('f = () => ("a\nb"', 1, 12)
})

test('compileDsl surfaces the L002 diagnostic with the program line and column', () => {
  const source = 'search synth, filter\nseed 3\nnoise(seed: 1).text(text: "open\n).write(o0)\nrender(o0)\n'
  const error = caught(() => compileDsl(source, createDefaultRegistry()))
  assert.equal(error.name, 'DslError')
  assert.equal(error.code, 'L002')
  assert.equal(error.message, '<dsl>:3:27: Unterminated string')
  assert.equal(error.line, 3)
  assert.equal(error.column, 27)
  // The string content reaches the parser raw, through `token.value`.
  const compiled = compileDsl('search synth, filter\nseed 3\nnoise(seed: 1).text(text: "a\\"b").write(o0)\nrender(o0)\n', createDefaultRegistry())
  const text = compiled.chains.flatMap((chain) => chain.steps).find((step) => step.definition?.id === 'filter/text').params.text
  assert.equal(text, 'a\\"b')
})
