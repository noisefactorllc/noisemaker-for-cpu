import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'

// Nesting of the three delimiter pairs is tracked by recursion in the value
// grammar, so a parenthesized expression, a call inside a call argument, and an
// array inside an array all parse to the same nested values, however deep.
// A delimiter that is left open and one that closes the wrong pair are told
// apart by their parse-time codes: P002 when a closer is owed (unclosed), and
// P001 when a closer does not match what is open (unmatched, including a
// surplus closer).

const registry = createDefaultRegistry()

function rejection(source) {
  const started = Date.now()
  try {
    parseDsl(source)
  } catch (error) {
    assert.ok(Date.now() - started < 2000, `${source} took too long`)
    assert.ok(error instanceof DslError, `${source}: ${error?.name}: ${error?.message}`)
    assert.equal(error.sourceName, '<dsl>', source)
    assert.match(error.message, /^<[^>]+>:\d+:\d+: .+$/, source)
    return error
  }
  assert.fail(`expected a parse error for ${JSON.stringify(source)}`)
}

const program = (body) => `search synth, filter, mixer\n${body}\nrender(o0)`

test('a deeply nested parenthesized expression evaluates to its value', () => {
  const source = program('noise(scale: (((((1 + 2)))) )).write(o0)')
  const call = parseDsl(source).chains[0].calls[0]
  assert.deepEqual(call.args.map((arg) => arg.name), ['scale'])
  assert.equal(call.args[0].value, 3, 'the nesting collapses to one number')
  // The compiler check uses the effect's real key: `scale` is not a
  // synth/noise parameter, and the parse result is what this case pins.
  assert.doesNotThrow(() => compileDsl(program('noise(scaleX: (((((1 + 2)))) )).write(o0)'), registry))
})

test('nested calls in argument positions parse to nested chains', () => {
  const call = parseDsl(program('blend(a: noise(octaves: 2), b: solid(color: vec4(0.1, 0.2, 0.3, 1.0))).write(o0)'))
    .chains[0].calls[0]
  const [a, b] = call.args
  assert.deepEqual([a.name, b.name], ['a', 'b'])
  assert.equal(a.value.kind, 'Chain')
  assert.deepEqual(a.value.calls.map((entry) => entry.name), ['noise'])
  assert.deepEqual(a.value.calls[0].args.map((arg) => [arg.name, arg.value]), [['octaves', 2]])
  assert.equal(b.value.kind, 'Chain')
  assert.deepEqual(b.value.calls.map((entry) => entry.name), ['solid'])
  const color = b.value.calls[0].args[0].value
  assert.equal(color.kind, 'vector')
  assert.deepEqual(color.values, [0.1, 0.2, 0.3, 1])
})

test('nested arrays keep their nesting instead of flattening', () => {
  const call = parseDsl(program('noise(points: [[1, 2], [3, [4, 5]]]).write(o0)')).chains[0].calls[0]
  assert.deepEqual(call.args[0].value, [[1, 2], [3, [4, 5]]])
})

test('an unclosed grouped paren is P002 where the closer was owed', () => {
  const error = rejection(program('noise(scale: (1 + 2).write(o0))'))
  assert.equal(error.message, '<dsl>:2:21: Expected ")"')
  assert.equal(error.code, 'P002')
  assert.deepEqual([error.line, error.column], [2, 21])
})

test('a surplus closing paren is P001 where it appears', () => {
  const error = rejection(program('noise(scale: 1)).write(o0))'))
  assert.equal(error.message, '<dsl>:2:16: Expected effect or IO function name')
  assert.equal(error.code, 'P001')
  assert.deepEqual([error.line, error.column], [2, 16])
})

test('an array closed by a paren is P001 where the bracket was owed', () => {
  const error = rejection(program('noise(color: [1, 2).write(o0)'))
  assert.equal(error.message, '<dsl>:2:19: Expected "]"')
  assert.equal(error.code, 'P001')
  assert.deepEqual([error.line, error.column], [2, 19])

  const nested = rejection(program('noise(color: [[1, 2]).write(o0)'))
  assert.equal(nested.code, 'P001')
  assert.equal(nested.message, '<dsl>:2:21: Expected "]"')
})

test('an object brace left open in a value is P001 where its closer was owed', () => {
  const error = rejection(program('noise(cfg: { a: 1 ).write(o0))'))
  assert.equal(error.message, '<dsl>:2:19: Expected "}"')
  assert.equal(error.code, 'P001')
  assert.deepEqual([error.line, error.column], [2, 19])

  const nested = rejection(program('noise(cfg: { a: (1 }).write(o0))'))
  assert.equal(nested.message, '<dsl>:2:20: Expected ")"')
  assert.equal(nested.code, 'P001')
  assert.deepEqual([nested.line, nested.column], [2, 20])
})

test('a value-position brace that closes itself stays a plain dict-literal error', () => {
  // `{}` is not a value in the grammar; it is reported at the brace, with no
  // delimiter code, because no closer was ever owed.
  for (const [body, column] of [['noise(scaleX: {a: 1}).write(o0)', 15], ['noise(cfg: { a: 1 }).write(o0)', 12]]) {
    const error = rejection(program(body))
    assert.equal(error.message, `<dsl>:2:${column}: Expected DSL value`, body)
    assert.equal(error.code, undefined, body)
  }
})

test('the same codes reach compileDsl and are stable across repeated parses', () => {
  const source = program('noise(color: [1, 2).write(o0)')
  assert.throws(() => compileDsl(source, registry), (error) => error.code === 'P001' && error.column === 19)
  assert.equal(rejection(source).message, rejection(source).message)
})
