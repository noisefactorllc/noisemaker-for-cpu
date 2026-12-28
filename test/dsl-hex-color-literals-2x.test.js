import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

const tokens = (source) => tokenizeDsl(source).map((token) => `${token.type}:${token.lexeme}`)

const program = (body) => `search synth, filter\n${body}\nrender(o0)`

function locatedError(fn) {
  try {
    fn()
  } catch (error) {
    assert.equal(error.name, 'DslError')
    return error
  }
  assert.fail('expected a DslError')
}

// --- valid: #RGB, #RRGGBB, #RRGGBBAA (leading # included in the length) -----

const VALID_HEX = [
  ['#fff', '#fff'],
  ['#123456', '#123456'],
  ['#12345678', '#12345678'],
  ['#aBc', '#aBc'],
  ['#AbCdEf09', '#AbCdEf09'],
]

test('valid hex literals of length 4, 7, and 9 tokenize as one color token', () => {
  for (const [source, lexeme] of VALID_HEX) {
    assert.deepEqual(tokens(source), [`color:${lexeme}`, 'eof:'], source)
    const [token] = tokenizeDsl(source)
    assert.equal(token.type, 'color', source)
    assert.equal(token.lexeme, lexeme, source)
    assert.equal(token.line, 1, source)
    assert.equal(token.column, 1, source)
  }
})

test('valid hex literals keep accurate start line and column', () => {
  assert.deepEqual(tokens('a\n  #fff'), ['identifier:a', 'color:#fff', 'eof:'])
  const located = tokenizeDsl('search synth, filter\n// c\n  let c = #AbCdEf09\nsolid(color: c).write(o0)\nrender(o0)')
    .filter((token) => token.type === 'color')
  assert.deepEqual(located.map((token) => [token.lexeme, token.line, token.column]), [['#AbCdEf09', 3, 11]])
})

test('valid hex literals parse to exact byte-over-255 values', () => {
  const byte = (value) => Number.parseInt(value, 16) / 255
  const colorOf = (literal) => parseDsl(`let c = ${literal}`).bindings[0].value

  assert.deepEqual([...colorOf('#fff')], [1, 1, 1])
  assert.deepEqual([...colorOf('#123456')], [byte('12'), byte('34'), byte('56')])
  assert.deepEqual([...colorOf('#12345678')], [byte('12'), byte('34'), byte('56'), byte('78')])
  assert.deepEqual([...colorOf('#aBc')], [byte('aa'), byte('bb'), byte('cc')])
  assert.deepEqual([...colorOf('#AbCdEf09')], [byte('ab'), byte('cd'), byte('ef'), byte('09')])
})

// --- invalid: every form is a stray `#`, reported as L001 at 1:1 -----------

const INVALID_HEX = [
  '#',
  '#1',
  '#12',
  '#1234',
  '#12345',
  '#1234567',
  '#123456789',
  '#ggg',
  '#123g',
  '#123456z',
  '#123_',
]

test('invalid hex literals all raise L001 Unexpected character at 1:1', () => {
  for (const literal of INVALID_HEX) {
    const error = locatedError(() => tokenizeDsl(literal, { sourceName: 'bad.dsl' }))
    assert.equal(error.code, 'L001', literal)
    assert.equal(error.sourceName, 'bad.dsl', literal)
    assert.equal(error.line, 1, literal)
    assert.equal(error.column, 1, literal)
    assert.equal(error.message, 'bad.dsl:1:1: Unexpected character "#"', literal)
  }
})

test('invalid hex literals are not split into a color plus trailing text', () => {
  // `#123g` must not become color:#123 + identifier:g.
  for (const literal of INVALID_HEX) {
    assert.throws(() => tokenizeDsl(literal), (error) => error.code === 'L001', literal)
  }
})

test('invalid hex literals report L001 at the literal inside a program', () => {
  for (const literal of INVALID_HEX) {
    const parsed = locatedError(() => parseDsl(program(`solid(color: ${literal}).write(o0)`)))
    assert.equal(parsed.code, 'L001', literal)
    assert.equal(parsed.line, 2, literal)
    assert.equal(parsed.column, 14, literal)
    assert.equal(parsed.message, '<dsl>:2:14: Unexpected character "#"', literal)

    const compiled = locatedError(() => compileDsl(program(`solid(color: ${literal}).write(o0)`), registry))
    assert.equal(compiled.code, 'L001', literal)
    assert.equal(compiled.line, 2, literal)
    assert.equal(compiled.column, 14, literal)
  }
})

test('a trailing identifier character rejects the whole hex literal', () => {
  for (const literal of ['#abcxyz', '#fff_', '#fff0', '#AbCdEf090']) {
    const error = locatedError(() => tokenizeDsl(literal))
    assert.equal(error.code, 'L001', literal)
    assert.equal(error.message, '<dsl>:1:1: Unexpected character "#"', literal)
  }

  // An unseparated identifier suffix inside a program is a lexer error, not a
  // color followed by a stray name.
  const error = locatedError(() => compileDsl(program('solid(color: #abcxyz).write(o0)'), registry))
  assert.equal(error.code, 'L001')
  assert.equal(error.line, 2)
  assert.equal(error.column, 14)
})
