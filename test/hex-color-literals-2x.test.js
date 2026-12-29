import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

// Canonical noisemaker 2.x lexer (shaders/src/lang/lexer.js): a HEX token is
// `#` plus exactly 3, 6, or 8 hex digits - 4, 7, or 9 characters counting the
// `#` - and must not be followed by an identifier character.
const VALID_HEX = ['#fff', '#123456', '#12345678', '#aBc', '#AbCdEf09']

// Every other `#` form raises the lexer's invalid-character diagnostic L001:
// `Unexpected character '#'` located at the `#`.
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

const locatedError = (fn) => {
  try {
    fn()
  } catch (error) {
    assert.equal(error.name, 'DslError')
    return error
  }
  assert.fail('expected a DslError')
}

// --- valid: lengths 4, 7, 9 including the leading `#` ----------------------

test('valid hex literals tokenize as a single HEX token of length 4, 7, or 9', () => {
  for (const literal of VALID_HEX) {
    assert.ok([4, 7, 9].includes(literal.length), literal)
    const [token, eof] = tokenizeDsl(literal)
    assert.equal(token.type, 'color', literal)
    assert.equal(token.lexeme, literal, literal)
    assert.equal(token.line, 1, literal)
    assert.equal(token.column, 1, literal)
    assert.equal(eof.type, 'eof', literal)
    assert.equal(eof.column, literal.length + 1, literal)
  }
})

test('valid hex values stay one token when not followed by an identifier char', () => {
  const separators = [' ', '\n', '\t', '(', ')', ',', '.', ';', '=', '+', '-', '*', '/', '%', '<', '>', ':', '[', ']', '}']
  for (const literal of VALID_HEX) {
    for (const separator of separators) {
      const source = `${literal}${separator}`
      assert.equal(tokenizeDsl(source)[0].type, 'color', JSON.stringify(source))
    }
  }
  // End of input also terminates the token.
  assert.equal(tokenizeDsl(VALID_HEX[0])[0].lexeme, VALID_HEX[0])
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

test('valid hex literals keep accurate line and column inside a program', () => {
  const located = tokenizeDsl('search synth\nlet c = #AbCdEf09\nrender(o0)').filter((token) => token.type === 'color')
  assert.deepEqual(located.map((token) => [token.lexeme, token.line, token.column]), [['#AbCdEf09', 2, 9]])
})

// --- invalid: every form is a stray `#`, L001 at the hash ------------------

test('invalid hex forms raise L001 Unexpected character at line 1 col 1', () => {
  for (const literal of INVALID_HEX) {
    const error = locatedError(() => tokenizeDsl(literal, { sourceName: 'bad.dsl' }))
    assert.equal(error.code, 'L001', JSON.stringify(literal))
    assert.equal(error.sourceName, 'bad.dsl', JSON.stringify(literal))
    assert.equal(error.line, 1, JSON.stringify(literal))
    assert.equal(error.column, 1, JSON.stringify(literal))
    assert.equal(error.message, 'bad.dsl:1:1: Unexpected character "#"', JSON.stringify(literal))
  }
})

test('invalid hex forms are never split into a color plus trailing text', () => {
  for (const literal of INVALID_HEX) {
    assert.throws(() => tokenizeDsl(literal), (error) => error.code === 'L001', JSON.stringify(literal))
  }
})

test('invalid hex forms raise L001 at the hash inside parse and compile', () => {
  for (const literal of INVALID_HEX) {
    const source = `search synth\nsolid(color: ${literal}).write(o0)\nrender(o0)`
    const parsed = locatedError(() => parseDsl(source))
    assert.equal(parsed.code, 'L001', JSON.stringify(literal))
    assert.equal(parsed.line, 2, JSON.stringify(literal))
    assert.equal(parsed.column, 14, JSON.stringify(literal))
    assert.equal(parsed.message, '<dsl>:2:14: Unexpected character "#"', JSON.stringify(literal))

    const compiled = locatedError(() => compileDsl(source, registry))
    assert.equal(compiled.code, 'L001', JSON.stringify(literal))
    assert.equal(compiled.line, 2, JSON.stringify(literal))
    assert.equal(compiled.column, 14, JSON.stringify(literal))
  }
})

test('a hex run followed by an identifier character rejects the whole literal', () => {
  for (const literal of ['#abcxyz', '#fff_', '#fff0', '#AbCdEf090', '#1234567z']) {
    const error = locatedError(() => tokenizeDsl(literal))
    assert.equal(error.code, 'L001', JSON.stringify(literal))
    assert.equal(error.message, '<dsl>:1:1: Unexpected character "#"', JSON.stringify(literal))
  }
})

test('every hex length other than 4, 7, and 9 is rejected', () => {
  for (let digits = 0; digits <= 10; digits += 1) {
    const source = `#${'a'.repeat(digits)}`
    if ([4, 7, 9].includes(source.length)) {
      assert.equal(tokenizeDsl(source)[0].type, 'color', source)
    } else {
      assert.equal(locatedError(() => tokenizeDsl(source)).code, 'L001', source)
    }
  }
})
