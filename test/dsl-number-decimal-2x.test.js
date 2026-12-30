// Leading-zero decimal fractions and the decimal member separator in the 2.x
// DSL lexer, pinned to the canonical 2.x lexer contract: a run of digits may be
// followed by '.' plus at least one digit as part of the same NUMBER, so
// `00.5` and `000.25` are single decimal literals whose leading zeros are
// padding (never octal), while a '.' with no digit after it is never absorbed
// and opens a member/chain segment instead (`1.foo`, `0.5.foo`).
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

const lex = (source) => tokenizeDsl(source).map(({ type, lexeme }) => `${type}:${lexeme}`)
const placed = (source) =>
  tokenizeDsl(source)
    .filter((token) => token.type !== 'eof')
    .map(({ type, lexeme, line, column, value }) => [type, lexeme, line, column, value])

const program = (body) => `search synth\n${body}\nrender(o0)`
const params = (body) => compileDsl(program(body), registry).chains[0].steps[0].params

function rejection(body) {
  try {
    compileDsl(program(body), registry)
  } catch (error) {
    return error
  }
  assert.fail(`expected a diagnostic for ${JSON.stringify(body)}`)
}

test('leading-zero decimal fractions are one NUMBER token with a decimal value', () => {
  assert.deepEqual(placed('00.5'), [['number', '00.5', 1, 1, 0.5]])
  assert.deepEqual(placed('000.25'), [['number', '000.25', 1, 1, 0.25]])
  assert.deepEqual(placed('007.5'), [['number', '007.5', 1, 1, 7.5]])
  assert.deepEqual(lex('00.5'), ['number:00.5', 'eof:'])
  // The spelling is preserved as the lexeme; only the value is normalized.
  const [token] = tokenizeDsl('000.25')
  assert.equal(token.lexeme, '000.25')
  assert.equal(token.value, 0.25)
  assert.equal(token.index, 0)
})

test('leading zeros before a decimal never mean octal and never split the token', () => {
  assert.deepEqual(lex('00'), ['number:00', 'eof:'])
  assert.deepEqual(lex('00.5'), ['number:00.5', 'eof:'])
  assert.deepEqual(lex('08.5'), ['number:08.5', 'eof:'])
  assert.deepEqual(lex('00.5 000.25'), ['number:00.5', 'number:000.25', 'eof:'])
  assert.deepEqual(placed('00.5 000.25').map(([type, text, , , value]) => [type, text, value]), [
    ['number', '00.5', 0.5],
    ['number', '000.25', 0.25],
  ])
})

test('a dot followed by a digit stays inside the literal', () => {
  assert.deepEqual(lex('1.5'), ['number:1.5', 'eof:'])
  assert.deepEqual(lex('1.50'), ['number:1.50', 'eof:'])
  assert.deepEqual(lex('00.50'), ['number:00.50', 'eof:'])
  assert.equal(tokenizeDsl('1.50')[0].value, 1.5)
  assert.deepEqual(placed('1.5'), [['number', '1.5', 1, 1, 1.5]])
})

test('a dot without a following digit is a member separator, not a fraction', () => {
  assert.deepEqual(placed('1.foo'), [
    ['number', '1', 1, 1, 1],
    ['punctuation', '.', 1, 2, undefined],
    ['identifier', 'foo', 1, 3, undefined],
  ])
  assert.deepEqual(placed('0.5.foo'), [
    ['number', '0.5', 1, 1, 0.5],
    ['punctuation', '.', 1, 4, undefined],
    ['identifier', 'foo', 1, 5, undefined],
  ])
  assert.deepEqual(lex('00.5.foo'), ['number:00.5', 'punctuation:.', 'identifier:foo', 'eof:'])
  assert.deepEqual(lex('2.5.foo'), ['number:2.5', 'punctuation:.', 'identifier:foo', 'eof:'])
})

test('the separator forms are discriminated from their numeric lookalikes', () => {
  // `1.foo` is not `1.5`: the second is one token, the first is three.
  assert.equal(tokenizeDsl('1.5').length, 2)
  assert.equal(tokenizeDsl('1.foo').length, 4)
  // `0.5.foo` keeps `0.5` whole while `0.5.5` keeps both fragments numeric.
  assert.deepEqual(lex('0.5.5'), ['number:0.5', 'number:.5', 'eof:'])
  assert.deepEqual(lex('0.5.foo'), ['number:0.5', 'punctuation:.', 'identifier:foo', 'eof:'])
  // A trailing dot after a leading-zero fraction is still only a dot.
  assert.deepEqual(lex('00.'), ['number:00', 'punctuation:.', 'eof:'])
  assert.deepEqual(lex('00.5.'), ['number:00.5', 'punctuation:.', 'eof:'])
})

test('every lexeme still reproduces the source and stays inside the number grammar', () => {
  for (const source of ['00.5', '000.25', '007.5', '1.foo', '1.5', '0.5.foo', '00.5.foo', '0.5.5']) {
    const tokens = tokenizeDsl(source)
    assert.equal(tokens.map((token) => token.lexeme).join(''), source, source)
    for (const token of tokens) {
      if (token.type !== 'number') continue
      assert.match(token.lexeme, /^(\d+(\.\d+)?|\.\d+)$/, `${source} ${token.lexeme}`)
      assert.equal(token.value, Number(token.lexeme), `${source} ${token.lexeme}`)
    }
  }
})

test('leading-zero fractions compile to their decimal value', () => {
  assert.equal(params('solid(alpha: 00.5).write(o0)').alpha, 0.5)
  assert.equal(params('solid(alpha: 000.25).write(o0)').alpha, 0.25)
  assert.deepEqual(compileDsl(program('solid(alpha: 00.5).write(o0)'), registry).diagnostics, [])
})

test('a member separator after a number is refused at the dot in expression position', () => {
  for (const [body, column] of [['solid(alpha: 1.foo).write(o0)', 15], ['solid(alpha: 0.5.foo).write(o0)', 17]]) {
    const error = rejection(body)
    assert.equal(error.name, 'DslError', body)
    assert.equal(error.code, 'P002', body)
    assert.equal(error.line, 2, body)
    assert.equal(error.column, column, body)
    assert.match(error.message, /Expected "\)"/, body)
  }
})
