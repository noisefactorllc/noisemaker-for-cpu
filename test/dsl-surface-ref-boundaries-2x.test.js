// Surface-reference boundaries in the CPU 2.x DSL lexer (src/dsl/tokenize.js).
// An output reference is a whole lowercase `o` plus digits, so glued, cased,
// underscore and `s`-prefixed forms stay plain identifiers, zero padding keeps
// the surface token, and a character that starts no token is L001 at its own
// line/column. The lexer never enforces the o0..o7 range: it hands back the
// padded/out-of-range token and the parser raises L004 downstream (see the
// `surface` vs `identifier` classification at src/dsl/tokenize.js:120-124 and
// parseSurface in src/dsl/parser.js). CPU 2.x has no SOURCE_REF token kind, so
// `sN` is an identifier here rather than a separate reference token.
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { parseDsl } from '../src/dsl/parser.js'

const lex = (source) => tokenizeDsl(source).map(({ type, lexeme }) => [type, lexeme])

const assertLexError = (source, line, column) => {
  assert.throws(
    () => tokenizeDsl(source),
    (error) => {
      assert.equal(error.code, 'L001', `${JSON.stringify(source)}: code`)
      assert.equal(error.line, line, `${JSON.stringify(source)}: line`)
      assert.equal(error.column, column, `${JSON.stringify(source)}: column`)
      return true
    },
    JSON.stringify(source),
  )
}

const SURFACES = ['o0', 'o1', 'o7', 'o8', 'o9', 'o10', 'o12', 'o00', 'o07', 'o123']
const IDENTIFIERS = [
  'o', 'o0x', 'o0_', 'o_0', 'o0O',
  's0', 's7', 's8', 's00', 's12', 's0_',
  'O0', 'S0', '_a', 'a_1',
]

test('o plus digits is a single surface token with accurate line/col', () => {
  for (const word of SURFACES) {
    assert.deepEqual(lex(word), [['surface', word], ['eof', '']], word)
  }
  assert.deepEqual(
    tokenizeDsl('a\n  o0').map(({ type, lexeme, line, column }) => [type, lexeme, line, column]),
    [['identifier', 'a', 1, 1], ['surface', 'o0', 2, 3], ['eof', '', 2, 5]],
  )
  assert.deepEqual(
    tokenizeDsl('o0  o12').map(({ line, column }) => [line, column]),
    [[1, 1], [1, 5], [1, 8]],
  )
})

test('glued, underscored, cased and s-prefixed forms are one identifier', () => {
  for (const word of IDENTIFIERS) {
    assert.deepEqual(lex(word), [['identifier', word], ['eof', '']], word)
  }
})

test('a surface run terminates cleanly at punctuation', () => {
  for (const closer of ['.', '(', ')', ',', ':', ']']) {
    assert.deepEqual(lex(`o0${closer}`), [['surface', 'o0'], ['punctuation', closer], ['eof', '']], `o0${closer}`)
  }
  // A following identifier run stays separate tokens in both directions.
  assert.deepEqual(lex('o0x o0'), [['identifier', 'o0x'], ['surface', 'o0'], ['eof', '']])
  assert.deepEqual(lex('run(o0).write(o7)').filter(([type]) => type === 'surface'), [
    ['surface', 'o0'], ['surface', 'o7'],
  ])
})

test('the lexer keeps out-of-range and padded refs as surface; L004 is parse-time', () => {
  // tokenize.js classifies on shape only, so o8/o12/o123 are surface tokens and
  // the lexer never raises L004; padding survives lexical analysis untouched.
  for (const word of ['o8', 'o12', 'o123', 'o00']) {
    assert.deepEqual(lex(word), [['surface', word], ['eof', '']], word)
  }
  // Range enforcement lives in parse.js: out-of-range surfaces fail there...
  for (const word of ['o8', 'o12', 'o123']) {
    assert.throws(
      () => parseDsl(`search synth\nsolid().write(${word})`),
      (error) => error.code === 'L004' && error.line === 2 && error.column === 15,
      word,
    )
  }
  // ...while zero-padded indices inside range re-read to a valid surface.
  assert.doesNotThrow(() => parseDsl('search synth\nsolid().write(o00)'))
})

test('an unexpected character is L001 at its own line/col across spacing', () => {
  assertLexError('@', 1, 1)
  assertLexError('$', 1, 1)
  assertLexError('`', 1, 1)
  assertLexError('~', 1, 1)
  // The surface/identifier run ends first, so the column is the character's.
  assertLexError('o00 @', 1, 5)
  assertLexError('s0 @', 1, 4)
  // Spaces, tabs, LF and CRLF each advance to the offending character.
  assertLexError('\n@', 2, 1)
  assertLexError('a\n\t@', 2, 2)
  assertLexError('a\r\n`', 2, 1)
  assertLexError('a \t $', 1, 5)
})
