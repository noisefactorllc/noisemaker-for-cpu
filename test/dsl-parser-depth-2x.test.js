import test from 'node:test'
import assert from 'node:assert/strict'

import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'

// CPU 2.x DSL parser nesting budget. The value grammar descends recursively
// through parentheses, array brackets, unary operators and call arguments, so a
// program could nest deeper than the call stack holds. Depth within the
// canonical 512 budget parses; one construct past it is a located DslError at
// line 2, never an uncaught RangeError whose message is "Maximum call stack
// size exceeded".

// The call enclosing the expression spends one unit of the same budget, so the
// deepest expression that still parses holds 511 constructs.
const program = (expression) =>
  `search synth\nlet a = noise(${expression})\nrender(o0)\n`

const parens = (n) => `${'('.repeat(n)}1${')'.repeat(n)}`
const brackets = (n) => `${'['.repeat(n)}1${']'.repeat(n)}`
const signs = (sign, n) => `${sign.repeat(n)}1`

function parses(n, expression) {
  assert.doesNotThrow(() => parseDsl(program(expression)), `${n} deep must parse`)
}

function overflow(expression, label) {
  let error = null
  try {
    parseDsl(program(expression))
  } catch (caught) {
    error = caught
  }
  assert.ok(error, `${label} must be rejected`)
  assert.ok(!(error instanceof RangeError), `${label}: ${error.message}`)
  assert.ok(error instanceof DslError, `${label}: ${error?.name}: ${error?.message}`)
  assert.equal(error.name, 'DslError', label)
  assert.equal(error.line, 2, label)
  assert.match(error.message, /Nesting exceeds the maximum depth of 512/, label)
  assert.match(error.message, /^<[^>]+>:2:\d+: /, label)
  return error
}

test('parentheses within the 512 budget parse, 512 is a located error', () => {
  parses(64, parens(64))
  parses(511, parens(511))
  const error = overflow(parens(512), '512 parens')
  assert.equal(error.column, 526)
  overflow(parens(1329), '1329 parens')
})

test('array brackets within the 512 budget parse, 512 is a located error', () => {
  parses(64, brackets(64))
  parses(511, brackets(511))
  const error = overflow(brackets(512), '512 brackets')
  assert.equal(error.column, 526)
  overflow(brackets(1329), '1329 brackets')
})

test('unary -/+ chains within the budget parse, 512 and 20000 are located errors', () => {
  for (const sign of ['-', '+']) {
    parses(64, signs(sign, 64))
    parses(511, signs(sign, 511))
    const error = overflow(signs(sign, 512), `512 ${sign}`)
    assert.equal(error.column, 526, `512 ${sign}`)
    overflow(signs(sign, 20000), `20000 ${sign}`)
  }
})

test('a unary sign in front of parentheses stops one construct earlier', () => {
  parses(510, `${'-'.repeat(510)}(1)`)
  overflow(`${'-'.repeat(511)}(1)`, '-511 + (1)')
  overflow(`${'-'.repeat(1329)}(1)`, '-1329 + (1)')
})

test('the enclosing call counts: a bare noise() plus 511 parens overflows', () => {
  overflow(`noise(${parens(511)})`, 'noise(511 parens)')
})

test('a flat chain stays flat and is not charged for its length', () => {
  const chain = `noise()${'.blur()'.repeat(513)}`
  assert.doesNotThrow(() => parseDsl(program(chain)), '513 blur() calls must parse')
  assert.doesNotThrow(() => parseDsl(program(`noise()${'.blur()'.repeat(2000)}`)), '2000 blur() calls must parse')
})

test('the failure is located at the construct that overflows, not the program head', () => {
  const error = overflow(parens(1329), '1329 parens')
  assert.equal(error.column, 526)
  assert.equal(program(parens(1329)).split('\n')[1][error.column - 1], '(')
})
