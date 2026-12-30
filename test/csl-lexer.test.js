import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeCsl } from '../src/csl/tokenize.js'

test('CSL lexer tracks comments, numbers, operators, and source locations', () => {
  const tokens = tokenizeCsl(`// shader\nuniform float gain = .5e+1;\n/* x */ gain *= 2.0;`, { sourceName: 'fixture.csl' })
  const visible = tokens.filter((token) => token.type !== 'eof')

  assert.deepEqual(
    visible.map(({ type, lexeme, line, column }) => [type, lexeme, line, column]),
    [
      ['keyword', 'uniform', 2, 1],
      ['keyword', 'float', 2, 9],
      ['identifier', 'gain', 2, 15],
      ['operator', '=', 2, 20],
      ['number', '.5e+1', 2, 22],
      ['punctuation', ';', 2, 27],
      ['identifier', 'gain', 3, 9],
      ['operator', '*=', 3, 14],
      ['number', '2.0', 3, 17],
      ['punctuation', ';', 3, 20],
    ],
  )
})

test('CSL lexer rejects unknown and unterminated input with a source location', () => {
  assert.throws(() => tokenizeCsl('@', { sourceName: 'bad.csl' }), /bad\.csl:1:1: Unexpected character/)
  assert.throws(() => tokenizeCsl('/* nope', { sourceName: 'bad.csl' }), /bad\.csl:1:1: Unterminated block comment/)
  // The location follows the tokens consumed so far, so the comment is reported
  // on its own line rather than at the head of the file.
  assert.throws(() => tokenizeCsl('float a;\n/*', { sourceName: 'bad.csl' }), /bad\.csl:2:1: Unterminated block comment/)
  assert.throws(() => tokenizeCsl('float a = 1e;', { sourceName: 'bad.csl' }), /bad\.csl:1:11: Invalid numeric exponent/)
  assert.throws(() => tokenizeCsl('float a = 1e+;', { sourceName: 'bad.csl' }), /bad\.csl:1:11: Invalid numeric exponent/)
  assert.throws(() => tokenizeCsl('a\u0000b', { sourceName: 'bad.csl' }), /bad\.csl:1:2: Unexpected character/)
})

// A number ends where its literal ends, and a following identifier starts a new
// token even without whitespace: `1a` is two tokens, not one malformed one.
test('CSL lexer splits number and identifier boundaries without whitespace', () => {
  const visible = tokenizeCsl('1a 2.0x .5f vec4x a1b1 _x 1.2.3 1.').filter((token) => token.type !== 'eof')

  assert.deepEqual(
    visible.map(({ type, lexeme, column }) => [type, lexeme, column]),
    [
      ['number', '1', 1],
      ['identifier', 'a', 2],
      ['number', '2.0', 4],
      ['identifier', 'x', 7],
      ['number', '.5', 9],
      ['identifier', 'f', 11],
      ['identifier', 'vec4x', 13],
      ['identifier', 'a1b1', 19],
      ['identifier', '_x', 24],
      ['number', '1.2', 27],
      ['number', '.3', 30],
      ['number', '1.', 33],
    ],
  )
  // `vec4x` is one identifier, so the keyword table matches whole lexemes only.
  assert.equal(visible.find((token) => token.lexeme === 'vec4x').type, 'identifier')
  // A comment only separates tokens; it never joins or splits them.
  assert.deepEqual(
    tokenizeCsl('a/**/b').filter((token) => token.type !== 'eof').map(({ lexeme, column }) => [lexeme, column]),
    [
      ['a', 1],
      ['b', 6],
    ],
  )
})

// The same program written with LF, CR and CRLF line endings must tokenize to
// the same tokens, lines and columns: only `\n` handling could differ.
test('CSL lexer treats LF, CR and CRLF line endings alike', () => {
  const lf = '// lead\nfloat a;\n/* mid */\nfloat b;\n'
  const project = (source) =>
    tokenizeCsl(source)
      .filter((token) => token.type !== 'eof')
      .map(({ type, lexeme, line, column }) => [type, lexeme, line, column])

  const expected = [
    ['keyword', 'float', 2, 1],
    ['identifier', 'a', 2, 7],
    ['punctuation', ';', 2, 8],
    ['keyword', 'float', 4, 1],
    ['identifier', 'b', 4, 7],
    ['punctuation', ';', 4, 8],
  ]
  assert.deepEqual(project(lf), expected)
  assert.deepEqual(project(lf.replace(/\n/g, '\r')), expected)
  assert.deepEqual(project(lf.replace(/\n/g, '\r\n')), expected)
})

// Operators are matched longest-first, so `>>=` stays one `>>` plus `=`
// rather than being split into `>` + `>=`, and a comment that spans lines moves
// the following tokens down without disturbing their columns.
test('CSL lexer matches the longest operator and counts comment line breaks', () => {
  const project = (source) =>
    tokenizeCsl(source)
      .filter((token) => token.type !== 'eof')
      .map(({ type, lexeme, line, column }) => [type, lexeme, line, column])

  assert.deepEqual(project('a>>=b a>=b a> =b a+++b a+-b'), [
    ['identifier', 'a', 1, 1],
    ['operator', '>>', 1, 2],
    ['operator', '=', 1, 4],
    ['identifier', 'b', 1, 5],
    ['identifier', 'a', 1, 7],
    ['operator', '>=', 1, 8],
    ['identifier', 'b', 1, 10],
    ['identifier', 'a', 1, 12],
    ['operator', '>', 1, 13],
    ['operator', '=', 1, 15],
    ['identifier', 'b', 1, 16],
    ['identifier', 'a', 1, 18],
    ['operator', '++', 1, 19],
    ['operator', '+', 1, 21],
    ['identifier', 'b', 1, 22],
    ['identifier', 'a', 1, 24],
    ['operator', '+', 1, 25],
    ['operator', '-', 1, 26],
    ['identifier', 'b', 1, 27],
  ])

  // A block comment is skipped whole, but each line break inside it still
  // advances the line counter, so the next token is reported on line 4.
  assert.deepEqual(project('float a;\n/* x\ny */\nfloat b;'), [
    ['keyword', 'float', 1, 1],
    ['identifier', 'a', 1, 7],
    ['punctuation', ';', 1, 8],
    ['keyword', 'float', 4, 1],
    ['identifier', 'b', 4, 7],
    ['punctuation', ';', 4, 8],
  ])
})

test('CSL lexer keeps number, identifier, and CR boundaries exact', () => {
  const project = (source) =>
    tokenizeCsl(source, { sourceName: 'edge.csl' })
      .map(({ type, lexeme, line, column }) => [type, lexeme, line, column])

  // A digit run directly against a member `.` stays a plain number, while a
  // leading `.` opens one; neither absorbs the following identifier.
  assert.deepEqual(project('a.5 1.e5 .5e2'), [
    ['identifier', 'a', 1, 1],
    ['number', '.5', 1, 2],
    ['number', '1.e5', 1, 5],
    // `1.e5` occupies columns 5-8, so the next literal opens at column 10 (the
    // space in between is column 9) and the 4-character input ends at 14.
    ['number', '.5e2', 1, 10],
    ['eof', '', 1, 14],
  ])
  // A decimal literal has no hexadecimal form: `0x10` is `0` then `x10`.
  assert.deepEqual(project('0x10'), [
    ['number', '0', 1, 1],
    ['identifier', 'x10', 1, 2],
    ['eof', '', 1, 5],
  ])
  // A CR-only line ending is a line break even when it ends the input; the line
  // counter must land on 2 with the EOF column measured on the new line.
  assert.deepEqual(project('a\r'), [['identifier', 'a', 1, 1], ['eof', '', 2, 1]])
  // Comments carry their own CR handling: a `//` comment closed by CR, and a
  // block comment spanning CRLF, both resume on the next line at column 1.
  assert.deepEqual(project('//t\rfloat a;'), [
    ['keyword', 'float', 2, 1],
    ['identifier', 'a', 2, 7],
    ['punctuation', ';', 2, 8],
    ['eof', '', 2, 9],
  ])
  assert.deepEqual(project('/*\r\n*/a'), [['identifier', 'a', 2, 3], ['eof', '', 2, 4]])
})

test('CSL lexer rejects malformed input and tolerates a missing options object', () => {
  const caught = (source, options) => {
    try {
      tokenizeCsl(source, options)
      return null
    } catch (error) {
      return error
    }
  }

  // An exponent marker must be followed by digits, in either sign.
  for (const source of ['1e', '1e+', '1e-', '1.0e']) {
    const error = caught(source, { sourceName: 'edge.csl' })
    assert.equal(error?.name, 'CslError', source)
    assert.match(error.message, /^edge\.csl:1:1: Invalid numeric exponent$/, source)
  }
  // An unterminated block comment is blamed where it opens, never at EOF.
  // (`/*/` closes immediately: the leading `/*` overlaps the trailing `*/`.)
  for (const source of ['/*', '/* x\ny']) {
    const error = caught(source, { sourceName: 'edge.csl' })
    assert.equal(error?.name, 'CslError', source)
    assert.equal(error.line, 1, source)
    assert.equal(error.column, 1, source)
    assert.match(error.message, /Unterminated block comment$/, source)
  }
  // Accepting a null options object must not change any token position, and the
  // default source name must still be the CSL placeholder.
  assert.deepEqual(
    tokenizeCsl('float a;', null).map(({ type, lexeme, line, column }) => [type, lexeme, line, column]),
    tokenizeCsl('float a;').map(({ type, lexeme, line, column }) => [type, lexeme, line, column]),
  )
  // A lex-only failure still carries the placeholder name and the offending
  // column (the `@`, not the `float` that precedes it).
  const error = caught('float @;', null)
  assert.equal(error?.name, 'CslError')
  assert.equal(error.line, 1)
  assert.equal(error.column, 7)
  assert.match(error.message, /^<csl>:1:7: Unexpected character "@"$/)
})
