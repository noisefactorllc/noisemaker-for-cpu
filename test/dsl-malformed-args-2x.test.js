import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'

// Malformed argument lists on the 2.x CPU DSL: a missing value after ':',
// leading/empty and doubled ',', and a trailing ',' that upstream accepts.
// Every rejected program is a located DslError; nothing hangs, no parser
// stack error escapes, and no written argument is dropped. A trailing comma
// before ')' is accepted and keeps the arguments it was written with.

const registry = createDefaultRegistry()
const BODY_LINE = 3

const program = (body) => `search synth, filter\nseed 3\n${body}\nrender(o0)\n`
const steps = (body) => compileDsl(program(body), registry).chains[0].steps
const params = (body) => steps(`${body}.write(o0)`).map((step) => step.params)

// Compile a body that must fail and return the error, insisting that the parse
// terminated promptly instead of looping.
function parseError(body) {
  const started = Date.now()
  try {
    compileDsl(program(`${body}.write(o0)`), registry)
  } catch (error) {
    assert.ok(Date.now() - started < 2000, `parsing ${body} took too long`)
    return error
  }
  return assert.fail(`expected ${body} to fail`)
}

// A rejection is a located DslError whose position is the token that could not
// start a value: the next ',' or ')' after the lacking argument.
function assertLocatedRejection(body, marker, from = 0) {
  const error = parseError(body)
  assert.ok(error instanceof DslError, `${body}: ${error?.name} ${error?.message}`)
  assert.ok(error instanceof SyntaxError, `${body} is not a SyntaxError`)
  assert.equal(error.name, 'DslError', body)
  assert.match(error.message, /: Expected DSL value$/, body)
  assert.equal(error.line, BODY_LINE, body)
  // `marker` is the token that could not start a value; the error points at it.
  const at = from === 'last' ? body.lastIndexOf(marker) : body.indexOf(marker, from)
  assert.equal(error.column, at + 1, body)
  return error
}

test('a missing value after a colon is a located DslError', () => {
  assertLocatedRejection('noise(scaleX:)', ')')
  assertLocatedRejection('noise(scaleX:, octaves: 2)', ',')
  assertLocatedRejection('noise(seed:)', ')')
  assertLocatedRejection('noise(seed: 1).blur(radiusX:)', ')', 'last')
  // The error keeps the offending source line, not the end of the program.
  assert.equal(parseError('noise(scaleX:)').sourceName, '<dsl>')
})

test('empty, leading and doubled commas are located DslErrors', () => {
  assertLocatedRejection('noise(,)', ',')
  assertLocatedRejection('noise(,1)', ',')
  assertLocatedRejection('noise(1,,2)', ',', 8)
  assertLocatedRejection('noise(1,, )', ',', 8)
  assertLocatedRejection('noise(seed: 1).blur(,)', ',', 'last')
})

test('a trailing comma keeps every argument and matches the comma-free call', () => {
  for (const [withComma, without] of [
    ['noise(3,)', 'noise(3)'],
    ['noise(scaleX: 12,)', 'noise(scaleX: 12)'],
    ['noise(seed: 1, octaves: 3,)', 'noise(seed: 1, octaves: 3)'],
    ['noise(seed: 1).blur(radiusX: 2,)', 'noise(seed: 1).blur(radiusX: 2)'],
  ]) {
    assert.equal(steps(`${withComma}.write(o0)`).length, steps(`${without}.write(o0)`).length, withComma)
    assert.deepEqual(params(withComma), params(without), withComma)
  }
  assert.equal(params('noise(3,)')[0].type, 3)
  assert.equal(params('noise(scaleX: 12,)')[0].scaleX, 12)
})

test('malformed argument lists terminate as DslError, never a stack error', () => {
  for (const body of [
    'noise(', 'noise(1,', 'noise(,', 'noise(1,,', 'noise(scaleX:',
    'noise(scaleX: 1,,octaves:)', 'noise(,,,).invert()', 'noise(1,2,,3)',
    'noise(scaleX: ,1)', 'noise(1 2)', 'noise(scaleX 1)', 'noise(scaleX::1)',
  ]) {
    const error = parseError(body)
    assert.ok(error instanceof DslError, `${body}: ${error?.name} ${error?.message}`)
    assert.ok(!(error instanceof TypeError), `${body}: ${error.message}`)
    assert.ok(!(error instanceof RangeError), `${body}: ${error.message}`)
    assert.match(error.message, /^<[^>]+>:\d+:\d+: .+$/, body)
  }
})

test('subchain rejects a missing value instead of dropping the argument', () => {
  // The program compiled before this fix, silently discarding `name`.
  for (const [body, expected] of [
    ['noise(seed: 1).subchain(name:) { .invert() }', 'Expected DSL value'],
    ['noise(seed: 1).subchain(name: ) { .invert() }', 'Expected DSL value'],
    ['noise(seed: 1).subchain(bogus:) { .invert() }', 'Expected DSL value'],
    ['noise(seed: 1).subchain(name: , id: "b") { .invert() }', 'Expected DSL value'],
  ]) {
    try {
      compileDsl(program(`${body}.write(o0)`), registry)
    } catch (error) {
      assert.ok(error instanceof DslError, `${body}: ${error?.name}`)
      assert.match(error.message, new RegExp(`: ${expected}$`), body)
      continue
    }
    assert.fail(`${body} was accepted`)
  }
  // A well-formed argument is still accepted, trailing comma or not, and keeps
  // its name. The compiler flattens the block, so read the parsed program.
  for (const call of ['subchain(name: "look") { .invert() }', 'subchain(name: "look",) { .invert() }']) {
    const ast = parseDsl(program(`noise(seed: 1).${call}.write(o0)`))
    const subchain = ast.chains[0].calls.find((entry) => entry.kind === 'Subchain')
    assert.equal(subchain.name, 'look', call)
  }
})
