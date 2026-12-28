// Number-literal edge cases in the 2.x DSL lexer, pinned to the upstream
// reference lexer (shaders/src/lang/lexer.js): a leading dot opens a NUMBER only
// when a digit follows it, a dot after digits joins the literal only when a
// digit follows that dot, so `1.` and `1.2.3` split instead of forming floats,
// leading zeros stay plain decimal, and exponent letters are never part of a
// NUMBER.
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const lex = (source) => tokenizeDsl(source).map(({ type, lexeme, value }) => (
  value === undefined ? [type, lexeme] : [type, lexeme, value]
))
const EOF = ['eof', '']

test('a leading dot followed by a digit is one NUMBER token', () => {
  assert.deepEqual(lex('.5'), [['number', '.5', 0.5], EOF])
  assert.deepEqual(lex('.25'), [['number', '.25', 0.25], EOF])
  assert.deepEqual(lex('.5+.25'), [['number', '.5', 0.5], ['operator', '+'], ['number', '.25', 0.25], EOF])
  assert.deepEqual(lex('.0'), [['number', '.0', 0], EOF])
  // Token span starts at the dot, not at the digit.
  const [token] = tokenizeDsl('.5')
  assert.deepEqual([token.type, token.column, token.index], ['number', 1, 0])
})

test('a dot without a following digit stays punctuation after a NUMBER', () => {
  assert.deepEqual(lex('1.'), [['number', '1', 1], ['punctuation', '.'], EOF])
  assert.deepEqual(lex('(1.)'), [
    ['punctuation', '('], ['number', '1', 1], ['punctuation', '.'], ['punctuation', ')'], EOF,
  ])
  assert.deepEqual(lex('1.)'), [['number', '1', 1], ['punctuation', '.'], ['punctuation', ')'], EOF])
  assert.deepEqual(lex('1. 2'), [['number', '1', 1], ['punctuation', '.'], ['number', '2', 2], EOF])
  // A bare dot is punctuation, never a zero-length number.
  assert.deepEqual(lex('.'), [['punctuation', '.'], EOF])
  assert.deepEqual(lex('1..2'), [
    ['number', '1', 1], ['punctuation', '.'], ['number', '.2', 0.2], EOF,
  ])
})

test('a second dot starts a new NUMBER, as version directives rely on', () => {
  assert.deepEqual(lex('1.2.3'), [['number', '1.2', 1.2], ['number', '.3', 0.3], EOF])
  assert.deepEqual(lex('1.2.3.4'), [
    ['number', '1.2', 1.2], ['number', '.3', 0.3], ['number', '.4', 0.4], EOF,
  ])
  assert.deepEqual(lex('0.5.foo'), [
    ['number', '0.5', 0.5], ['punctuation', '.'], ['identifier', 'foo'], EOF,
  ])
})

test('leading-zero decimals lex as plain decimal NUMBER tokens', () => {
  assert.deepEqual(lex('007'), [['number', '007', 7], EOF])
  assert.deepEqual(lex('00.5'), [['number', '00.5', 0.5], EOF])
  assert.deepEqual(lex('00'), [['number', '00', 0], EOF])
  assert.deepEqual(lex('0.5'), [['number', '0.5', 0.5], EOF])
  assert.deepEqual(lex('007 + 08'), [
    ['number', '007', 7], ['operator', '+'], ['number', '08', 8], EOF,
  ])
})

test('exponent letters are not part of a NUMBER token', () => {
  assert.deepEqual(lex('1e5'), [['number', '1', 1], ['identifier', 'e5'], EOF])
  assert.deepEqual(lex('1E5'), [['number', '1', 1], ['identifier', 'E5'], EOF])
  assert.deepEqual(lex('1.5e-3'), [
    ['number', '1.5', 1.5], ['identifier', 'e'], ['operator', '-'], ['number', '3', 3], EOF,
  ])
  assert.deepEqual(lex('.5e2'), [['number', '.5', 0.5], ['identifier', 'e2'], EOF])
})

test('edge-case literals parse to the same numbers the lexer reports', () => {
  const ast = parseDsl([
    'search synth',
    'let a = .5',
    'let b = 007',
    'let c = 00.5',
    'render(o0)',
  ].join('\n'))
  assert.deepEqual(ast.bindings.map((binding) => [binding.name, binding.value]), [
    ['a', 0.5], ['b', 7], ['c', 0.5],
  ])
})

test('leading-dot and leading-zero arguments compile without diagnostics', () => {
  const compiled = compileDsl([
    'search synth',
    'noise(seed: 007, hueRotation: 00.5, hueRange: .25).write(o0)',
    'render(o0)',
  ].join('\n'), createDefaultRegistry())
  assert.deepEqual(compiled.diagnostics, [])
  const params = compiled.chains[0].steps[0].params
  assert.equal(params.seed, 7)
  assert.equal(params.hueRotation, 0.5)
  assert.equal(params.hueRange, 0.25)
})
