import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

// CPU 2.x DSL `%` modulo: tokenized at multiplicative precedence beside `*` and
// `/`, folded with truncating remainder semantics (`math.fmod`, JavaScript's
// `%`), kept as a deferred operation for a zero divisor, and `1 / 4` remains a
// real scalar division.

const registry = createDefaultRegistry()

// A let binding's authored value, read from the AST so no parameter type can
// clamp or coerce the folded number.
const bound = (literal) => parseDsl(`let a = ${literal}\n`).bindings[0].value

// The compiled value of a float parameter (classicNoisedeck `distortion` spans
// -100..100, so no oracle value is clamped).
const floatParam = (literal) =>
  compileDsl(`search synth, classicNoisedeck\nsolid().lensDistortion(distortion: ${literal}).write(o0)\nrender(o0)`, registry)
    .chains[0].steps[1].params.distortion

test('% is an operator token, so it reaches the parser like * and /', () => {
  assert.deepEqual(
    tokenizeDsl('7 % 3').map((token) => `${token.type}:${token.lexeme}`),
    ['number:7', 'operator:%', 'number:3', 'eof:'],
  )
})

test('modulo folds as a truncating remainder, not a floored one', () => {
  assert.equal(bound('7 % 3'), 1)
  assert.equal(bound('-7 % 3'), -1) // floored modulo would give 2
  assert.equal(bound('7 % -3'), 1) // floored modulo would give -2
  assert.equal(bound('5.5 % 2'), 1.5)
})

test('% sits at multiplicative precedence, left-associative', () => {
  assert.equal(bound('1 + 7 % 3 * 2'), 3)
  assert.equal(bound('10 % 6 % 3'), 1) // (10 % 6) % 3, never 10 % (6 % 3)
  assert.equal(bound('7 * 3 % 2'), 1)
})

test('a zero divisor is preserved as a deferred operation, never folded', () => {
  const value = bound('7 % 0')
  assert.equal(value.kind, 'binary')
  assert.equal(value.operator, '%')
  assert.deepEqual([value.left, value.right], [7, 0])
  assert.equal(Number.isNaN(value), false)
})

test('division of integer operands is real scalar division', () => {
  assert.equal(bound('1 / 4'), 0.25)
})

test('the compiler folds the same values for a parameter', () => {
  assert.equal(floatParam('7 % 3'), 1)
  assert.equal(floatParam('-7 % 3'), -1)
  assert.equal(floatParam('7 % -3'), 1)
  assert.equal(floatParam('5.5 % 2'), 1.5)
  assert.equal(floatParam('1 + 7 % 3 * 2'), 3)
  assert.equal(floatParam('10 % 6 % 3'), 1)
  assert.equal(floatParam('1 / 4'), 0.25)
})
