import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

// noisemaker 2.x DSL lexer semantics (shaders/src/lang/lexer.js, pinned in
// scripts/upstream/pinned-source-manifest.json at sha256 5fc93773587a3718...):
// a line break advances on LF only (see shaders/test/test_diagnostic_locations.js
// lines 10-11). CR is ordinary whitespace that occupies one column, so CRLF
// advances once, via its LF, and a lone CR is never a line break. Diagnostics
// report 1-based line and column.
const registry = createDefaultRegistry()

const tokensOf = (source) => tokenizeDsl(source).map(({ type, lexeme, line, column }) => [type, lexeme, line, column])

const compileProgram = (eol, body = 'solid().write(o0)\nsolid().write(o0)') =>
  compileDsl(`search synth\nseed 3\n${body}\nrender(o0)`.replace(/\n/g, eol), registry)

test('LF advances lines; token and EOF positions are 1-based', () => {
  assert.deepEqual(tokensOf('a\nb'), [
    ['identifier', 'a', 1, 1],
    ['identifier', 'b', 2, 1],
    ['eof', '', 2, 2],
  ])
  assert.deepEqual(tokensOf('a\n\n b'), [
    ['identifier', 'a', 1, 1],
    ['identifier', 'b', 3, 2],
    ['eof', '', 3, 3],
  ])
})

test('CRLF compiles cleanly and advances exactly one line per LF', () => {
  assert.deepEqual(tokensOf('a\r\nb'), [
    ['identifier', 'a', 1, 1],
    ['identifier', 'b', 2, 1],
    ['eof', '', 2, 2],
  ])
  assert.deepEqual(tokensOf('a\r\n\r\nb\r\n'), [
    ['identifier', 'a', 1, 1],
    ['identifier', 'b', 3, 1],
    ['eof', '', 4, 1],
  ])
  // A plain program compiled from CRLF source reports no diagnostics.
  const compiled = compileProgram('\r\n')
  assert.deepEqual(compiled.diagnostics, [])
  assert.equal(compiled.chains.length, 2)
  // Both chains parse into a solid() effect step plus a write() sink step.
  assert.deepEqual(
    compiled.chains.map((chain) => chain.steps.map((step) => step.definition?.id ?? step.kind)),
    [
      ['synth/solid', 'write'],
      ['synth/solid', 'write'],
    ],
  )
})

test('CRLF diagnostics report the same 1-based positions as LF', () => {
  for (const eol of ['\n', '\r\n']) {
    assert.throws(
      () => compileProgram(eol, 'solid().write(o0)\nsolid()..write(o0)'),
      (error) => {
        assert.equal(error.line, 4, JSON.stringify(eol))
        assert.equal(error.column, 9, JSON.stringify(eol))
        assert.equal(error.message, '<dsl>:4:9: Expected effect or IO function name', JSON.stringify(eol))
        return true
      },
    )
  }
  for (const eol of ['\n', '\r\n']) {
    assert.throws(
      () => tokenizeDsl(`a${eol}b${eol}c${eol}@`),
      (error) => {
        assert.equal(error.line, 4, JSON.stringify(eol))
        assert.equal(error.column, 1, JSON.stringify(eol))
        assert.equal(error.message, `<dsl>:4:1: Unexpected character "@"`, JSON.stringify(eol))
        return true
      },
    )
  }
})

test('lone CR occupies one column and never advances the line', () => {
  assert.deepEqual(tokensOf('a\rb'), [
    ['identifier', 'a', 1, 1],
    ['identifier', 'b', 1, 3],
    ['eof', '', 1, 4],
  ])
  assert.deepEqual(tokensOf('a\r\rb'), [
    ['identifier', 'a', 1, 1],
    ['identifier', 'b', 1, 4],
    ['eof', '', 1, 5],
  ])
  // The CR of a CRLF still occupies a column before its LF resets it.
  assert.deepEqual(tokensOf('ab\r\ncd'), [
    ['identifier', 'ab', 1, 1],
    ['identifier', 'cd', 2, 1],
    ['eof', '', 2, 3],
  ])
  assert.throws(
    () => tokenizeDsl('a\r@'),
    (error) => error.line === 1 && error.column === 3 && error.message === '<dsl>:1:3: Unexpected character "@"',
  )
})

test('// comments end at CR or LF; block comments count LF only', () => {
  // A lone CR ends the comment (so `b` is code), but only the LF advances the
  // line, so `b` stays on line 1 after the CR's column.
  assert.deepEqual(tokensOf('a // c\rb\nc'), [
    ['identifier', 'a', 1, 1],
    ['identifier', 'b', 1, 8],
    ['identifier', 'c', 2, 1],
    ['eof', '', 2, 2],
  ])
  assert.deepEqual(tokensOf('a // c\r\r\nc'), [
    ['identifier', 'a', 1, 1],
    ['identifier', 'c', 2, 1],
    ['eof', '', 2, 2],
  ])
  assert.deepEqual(tokensOf('a // c\r\nb'), [
    ['identifier', 'a', 1, 1],
    ['identifier', 'b', 2, 1],
    ['eof', '', 2, 2],
  ])
  // A block comment spanning CRLF advances one line and leaves the column as
  // the LF/Cs put it; a block comment spanning a lone CR stays on line 1.
  assert.deepEqual(tokensOf('a/*x\r\n*/b'), [
    ['identifier', 'a', 1, 1],
    ['identifier', 'b', 2, 3],
    ['eof', '', 2, 4],
  ])
  assert.deepEqual(tokensOf('a/*x\r*/b'), [
    ['identifier', 'a', 1, 1],
    ['identifier', 'b', 1, 8],
    ['eof', '', 1, 9],
  ])
})

test('a trailing CR at EOF is whitespace, never a phantom line break', () => {
  // A lone CR still occupies its column, so EOF sits one past it on line 1.
  assert.deepEqual(tokensOf('a\r'), [
    ['identifier', 'a', 1, 1],
    ['eof', '', 1, 3],
  ])
  // A line comment ended by that CR leaves EOF on the same line too.
  assert.deepEqual(tokensOf('a // c\r'), [
    ['identifier', 'a', 1, 1],
    ['eof', '', 1, 8],
  ])
  // A trailing CRLF does advance: EOF reports line 2, column 1.
  assert.deepEqual(tokensOf('a\r\n'), [
    ['identifier', 'a', 1, 1],
    ['eof', '', 2, 1],
  ])
  // Unterminated block comments and strings blame their opener under CRLF as
  // they do under LF; the trailing CRLF adds no line to the diagnostic.
  for (const eol of ['', '\r\n', '\r\n\r\n']) {
    assert.throws(
      () => tokenizeDsl(`a/*x${eol}`),
      (error) => error.line === 1 && error.column === 2 && error.message === '<dsl>:1:2: Unterminated block comment',
      JSON.stringify(eol),
    )
    assert.throws(
      () => tokenizeDsl(`"""abc${eol}`),
      (error) => error.line === 1 && error.column === 1 && error.message === '<dsl>:1:1: Unterminated string',
      JSON.stringify(eol),
    )
  }
})

test('=> arrows split by CRLF keep their own 1-based positions', () => {
  assert.deepEqual(tokensOf('a\r\n=>\r\nb'), [
    ['identifier', 'a', 1, 1],
    ['punctuation', '=>', 2, 1],
    ['identifier', 'b', 3, 1],
    ['eof', '', 3, 2],
  ])
})

test('triple-quoted strings count lines on LF only, with CRLF and LF positions matching', () => {
  const positions = (source) => tokenizeDsl(source).map(({ type, line, column }) => [type, line, column])
  // Content stays raw, so compare positions rather than content bytes.
  assert.deepEqual(positions('"""x\r\ny""" b'), positions('"""x\ny""" b'))
  assert.deepEqual(tokensOf('"""x\r\ny""" b'), [
    ['string', 'x\r\ny', 1, 1],
    ['identifier', 'b', 2, 6],
    ['eof', '', 2, 7],
  ])
})

test('escaped line breaks inside single-line strings follow the LF-only rule', () => {
  // An escape swallows exactly one character, so `\` + LF keeps the literal
  // open and the following token lands on the continued line (parity with
  // test/dsl-string-escapes-2x.test.js).
  assert.deepEqual(tokensOf('"a\\\nb" x'), [
    ['string', 'a\\\nb', 1, 1],
    ['identifier', 'x', 2, 4],
    ['eof', '', 2, 5],
  ])
  // `\` + CR consumes the CR only, so no line advance happens at all.
  assert.deepEqual(tokensOf('"a\\\rb" c'), [
    ['string', 'a\\\rb', 1, 1],
    ['identifier', 'c', 1, 8],
    ['eof', '', 1, 9],
  ])
  // `\` + CRLF: the escape eats `\` and the CR, then the following LF reaches
  // the lexer's unescaped-newline guard. Whether pinned noisemaker 2.x rejects
  // this too was NOT verified here (no upstream checkout available), so this
  // only pins the invariant: the diagnostic is anchored at the opening quote
  // and reports no phantom line advance. If the lexer ever accepts the form,
  // its token positions must still match the LF tokenization above.
  let outcome
  try {
    outcome = { tokens: tokensOf('"a\\\r\nb" x') }
  } catch (error) {
    outcome = { error }
  }
  if (outcome.error) {
    assert.equal(outcome.error.name, 'DslError')
    assert.equal(outcome.error.line, 1)
    assert.equal(outcome.error.column, 1)
    assert.equal(outcome.error.message, '<dsl>:1:1: Unterminated string')
  } else {
    // Accepted: the lexeme keeps the raw CRLF, as the pinned lexer keeps every
    // escape raw, while the token type/value and line fit the positions below.
    assert.deepEqual(outcome.tokens, [['string', 'a\\\r\nb', 1, 1], ['identifier', 'x', 2, 4], ['eof', '', 2, 5]])
  }
  // CRLF elsewhere in a program must not disturb escapes or later positions.
  assert.deepEqual(tokensOf('"a\\"b"\r\nc'), [
    ['string', 'a\\"b', 1, 1],
    ['identifier', 'c', 2, 1],
    ['eof', '', 2, 2],
  ])
})
