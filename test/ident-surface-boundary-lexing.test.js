// Surface-reference boundaries, identifier shapes and the L001/L004 lexer
// diagnostics in the 2.x DSL lexer, mirroring shaders/src/lang/lexer.js:
// an output reference is `oN` (a whole identifier, never a prefix), the other
// reference forms stay plain identifiers, reserved words and references are
// case-sensitive, and a character that starts no token is a lexical error.
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const lex = (source) => tokenizeDsl(source).map(({ type, lexeme }) => [type, lexeme])
const registry = createDefaultRegistry()

const assertLexError = (source, code, line, column, label = source) => {
  assert.throws(
    () => tokenizeDsl(source),
    (error) => {
      assert.equal(error.code, code, `${label}: code (${error.message})`)
      assert.equal(error.line, line, `${label}: line (${error.message})`)
      assert.equal(error.column, column, `${label}: column (${error.message})`)
      return true
    },
    label,
  )
}

test('an output reference is matched only as a whole word', () => {
  for (const word of ['o0_foo', 'o0a', 'o1x', 'o7_', 'o0_', 'o', 'o0x', 'o0_0']) {
    assert.deepEqual(lex(word), [['identifier', word], ['eof', '']], word)
  }
  for (let index = 0; index <= 7; index += 1) {
    assert.deepEqual(lex(`o${index}`), [['surface', `o${index}`], ['eof', '']], `o${index}`)
    assert.deepEqual(lex(`o${index}_foo`), [['identifier', `o${index}_foo`], ['eof', '']])
  }
})

test('the s/vol/geo/xyz/vel/rgba/mesh reference forms lex as plain identifiers', () => {
  const words = [
    's0', 's7', 's1_copy', 'vol0', 'vol7', 'vol0_tmp', 'geo0', 'geo7', 'geo1x',
    'xyz0', 'xyz7', 'xyz0_pos', 'vel0', 'vel7', 'vel2_in', 'rgba0', 'rgba7',
    'rgba0_bg', 'mesh0', 'mesh7', 'mesh0_hi', 'o8_custom', 'o10x',
  ]
  for (const word of words) {
    assert.deepEqual(lex(word), [['identifier', word], ['eof', '']], word)
  }
  // Every index of every non-output family stays a plain identifier, even
  // standalone: only `oN` is a surface reference in the 2.x lexer.
  for (const family of ['s', 'vol', 'geo', 'xyz', 'vel', 'rgba', 'mesh']) {
    for (let index = 0; index <= 7; index += 1) {
      const word = `${family}${index}`
      assert.deepEqual(lex(word), [['identifier', word], ['eof', '']], word)
      assert.deepEqual(lex(`${word}_x`), [['identifier', `${word}_x`], ['eof', '']], `${word}_x`)
    }
  }
  // Adjacent to a surface reference, the boundary still holds.
  assert.deepEqual(lex('o0 s1_copy vol0_tmp geo1x xyz0_pos'), [
    ['surface', 'o0'], ['identifier', 's1_copy'], ['identifier', 'vol0_tmp'],
    ['identifier', 'geo1x'], ['identifier', 'xyz0_pos'], ['eof', ''],
  ])
})

test('an out-of-range output reference raises L004 standalone', () => {
  for (const word of ['o8', 'o9', 'o10', 'o99']) {
    assert.throws(
      () => parseDsl(`search synth\nsolid().write(${word})`),
      (error) => {
        assert.equal(error.code, 'L004', `${word}: ${error.message}`)
        assert.equal(error.line, 2, word)
        assert.equal(error.column, 15, word)
        return true
      },
      word,
    )
    assert.throws(() => compileDsl(`search synth\nsolid().write(o0)\nrender(${word})`, registry), /Surface reference must be o0 through o7/, word)
  }
  // Every position that parses a surface reference reports L004 at the
  // reference itself, not at the enclosing call.
  for (const [body, line, column] of [
    ['solid().write(o8)', 2, 15],
    ['read(o8).write(o0)', 2, 6],
    ['noise3d().write3d(o8, geo0)', 2, 19],
    ['noise3d().write3d(vol0, o8)', 2, 25],
    ['noise(scaleX: 1).blendMode(blendTex: o9).write(o0)', 2, 38],
    ['solid().write(o0)\nrender(o10)', 3, 8],
    ['let x = o8', 2, 9],
  ]) {
    assert.throws(
      () => parseDsl(`search synth\n${body}`),
      (error) => error.code === 'L004' && error.line === line && error.column === column,
      body,
    )
  }
  // The index is re-read from the token, so a padded index still resolves.
  assert.doesNotThrow(() => parseDsl('search synth\nsolid().write(o00)'))
  // `o8` as text is not a reference: L004 comes from the token, not the source.
  assert.doesNotThrow(() => parseDsl('search synth\n// o8\nsolid().write(o0)'))
  assert.throws(
    () => compileDsl('search synth\nsolid().write(o0)\nrender("o8")', registry),
    (error) => error.code !== 'L004' && /Expected surface reference/.test(error.message),
  )
})

test('o8 as a suffix is an identifier, and .o8 after a dot is not an L004', () => {
  assert.deepEqual(lex('o8_custom'), [['identifier', 'o8_custom'], ['eof', '']])
  // write(o8_custom) fails as a missing surface, not as an out-of-range o8.
  assert.throws(
    () => compileDsl('search synth\nsolid().write(o8_custom)', registry),
    (error) => {
      assert.notEqual(error.code, 'L004', error.message)
      assert.doesNotMatch(error.message, /Surface reference must be o0 through o7/)
      return true
    },
  )
  // Member access keeps the surface token but never validates the index.
  assert.deepEqual(lex('noise.o8'), [
    ['identifier', 'noise'], ['punctuation', '.'], ['surface', 'o8'], ['eof', ''],
  ])
  assert.doesNotThrow(() => parseDsl('search synth\nlet p = noise.o8'))
  assert.doesNotThrow(() => compileDsl(
    'search synth, mixer\nlet k = noise.o8\nnoise().blendMode(blendTex: k).write(o0)\nrender(o0)',
    registry,
  ))
})

test('underscore-leading and uppercase-initial tokens are plain identifiers', () => {
  for (const word of ['_', '_a', '_0', '_o0', 'O0', 'S0', 'Vol0', 'Rgba0', 'Let', 'True', 'Render', 'Search', 'Write']) {
    assert.deepEqual(lex(word), [['identifier', word], ['eof', '']], word)
  }
  assert.deepEqual(lex('_ _a _0'), [
    ['identifier', '_'], ['identifier', '_a'], ['identifier', '_0'], ['eof', ''],
  ])
  // Keywords and surface references are case-sensitive lowercase only.
  assert.deepEqual(lex('let true render subchain'), [
    ['keyword', 'let'], ['keyword', 'true'], ['keyword', 'render'],
    ['keyword', 'subchain'], ['eof', ''],
  ])
  assert.doesNotThrow(() => parseDsl('search synth\nlet O0 = noise()\nlet Render = noise()'))
})

test('unexpected ASCII and non-ASCII characters raise L001 at their own position', () => {
  assertLexError('@', 'L001', 1, 1)
  assertLexError('$', 'L001', 1, 1)
  assertLexError('~', 'L001', 1, 1)
  assertLexError('`', 'L001', 1, 1)
  assertLexError('\\', 'L001', 1, 1)
  assertLexError('?', 'L001', 1, 1)
  assertLexError('noise()\n\n   @', 'L001', 3, 4)
  assertLexError('noise()\n  $x', 'L001', 2, 3)
  assertLexError('noise(\n  \u2603\n)', 'L001', 2, 3)
  assertLexError('a@b', 'L001', 1, 2)
  assertLexError('solid().write(o0) \u00e9', 'L001', 1, 19)
  // A surface reference or identifier run ends before the offending character,
  // so the reported column is the character's own, not the run's start.
  assertLexError('o0@', 'L001', 1, 3)
  assertLexError('s0 @', 'L001', 1, 4)
  assertLexError('o0_foo$', 'L001', 1, 7)
  // Tabs count as one column; a CR-only break does not advance the line.
  assertLexError('a\n\t@', 'L001', 2, 2)
  assertLexError('a\r\n@', 'L001', 2, 1)
  // Inside a string or a comment the same characters are ordinary text.
  assert.deepEqual(tokenizeDsl('"@ $ ~ \u00e9"').map(({ type }) => type), ['string', 'eof'])
  assert.deepEqual(tokenizeDsl('// @ $\nnoise()').map(({ type }) => type), ['identifier', 'punctuation', 'punctuation', 'eof'])
  assert.deepEqual(tokenizeDsl('/* @ $ */ noise()').map(({ type }) => type), ['identifier', 'punctuation', 'punctuation', 'eof'])
})

test('the literal is preserved verbatim in the L001 message', () => {
  assert.throws(() => tokenizeDsl('a\n @'), (error) => {
    assert.equal(error.message, '<dsl>:2:2: Unexpected character "@"')
    return true
  })
  assert.throws(() => tokenizeDsl('x\n\u00e9'), (error) => {
    assert.equal(error.message, '<dsl>:2:1: Unexpected character "\u00e9"')
    return true
  })
})
