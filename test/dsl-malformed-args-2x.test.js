import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'

// Malformed argument lists in the CPU 2.x DSL: a missing value after ':', and
// leading/empty and doubled ','. Every rejection is a located parse error raised
// promptly -- never a hang, no escaping stack error -- and an accepted trailing
// ',' keeps every argument it was written with.

const registry = createDefaultRegistry()
const BODY_LINE = 3
const program = (call) => `search synth, filter\nseed 3\n${call}.write(o0)\nrender(o0)\n`
const params = (call) => compileDsl(program(call), registry).chains[0].steps.map((step) => step.params)

function rejection(call) {
  const started = Date.now()
  try {
    compileDsl(program(call), registry)
  } catch (error) {
    assert.ok(Date.now() - started < 2000, `${call} took too long`)
    assert.ok(error instanceof DslError, `${call}: ${error?.name}: ${error?.message}`)
    // DslError extends SyntaxError, and the rejection keeps the program name.
    assert.ok(error instanceof SyntaxError, `${call} is not a SyntaxError`)
    assert.ok(!(error instanceof TypeError) && !(error instanceof RangeError), call)
    assert.equal(error.name, 'DslError', call)
    assert.equal(error.sourceName, '<dsl>', call)
    assert.equal(error.line, BODY_LINE, call)
    assert.match(error.message, /: Expected DSL value$/, call)
    return error
  }
  return assert.fail(`expected ${call} to fail`)
}

// The reported column is that of the token that cannot start a value.
function rejects(call, marker, from = 0) {
  const at = from === 'last' ? call.lastIndexOf(marker) : call.indexOf(marker, from)
  assert.equal(rejection(call).column, at + 1, call)
}

test('a missing value after a colon is a located parse error', () => {
  rejects('noise(scale:)', ')')
  rejects('noise(seed:)', ')')
  rejects('noise(scale: ,1)', ',')
  rejects('noise(scale:, octaves: 2)', ',')
  rejects('noise(seed: 1, octaves:)', ')')
  rejects('noise(seed: 1).blur(radiusX:)', ')', 'last')
  rejects('noise(1).subchain(name:) { .invert() }', ')', 23)
})

test('empty, leading and doubled commas are located parse errors', () => {
  rejects('noise(,)', ',')
  rejects('noise(,1)', ',')
  rejects('noise(1,,2)', ',', 8)
  rejects('noise(1,2,,3)', ',', 10)
  rejects('noise(1,, )', ',', 8)
  rejects('noise(1,2,,)', ',', 'last')
  rejects('noise(seed: 1, , octaves: 2)', ',', 14)
  rejects('noise(seed: 1).blur(,)', ',', 'last')
})

test('a trailing comma before ) is accepted and keeps every argument', () => {
  for (const [withComma, plain] of [
    ['noise(1,)', 'noise(1)'],
    ['noise(scaleX: 12,)', 'noise(scaleX: 12)'],
    ['noise(seed: 3, octaves: 4,)', 'noise(seed: 3, octaves: 4)'],
    ['noise(1).blur(radiusX: 2,)', 'noise(1).blur(radiusX: 2)'],
    ['noise(\n  seed: 3,\n  octaves: 4,\n  )', 'noise(seed: 3, octaves: 4)'],
  ]) {
    assert.deepEqual(params(withComma), params(plain), withComma)
  }
  const [noise, blur] = params('noise(seed: 3, octaves: 4,).blur(radiusX: 2,)')
  assert.equal(noise.seed, 3)
  assert.equal(noise.octaves, 4)
  assert.equal(blur.radiusX, 2)
  assert.equal(params('noise(12,)')[0].type, 12)
})

test('malformed argument lists terminate as located parse errors', () => {
  for (const call of [
    'noise(', 'noise(1,', 'noise(,', 'noise(1,,', 'noise(scaleX:',
    'noise(scaleX: 1,,octaves:)', 'noise(,,,).invert()', 'noise(1,2,3',
    'noise(1 2)', 'noise(scaleX 1)', 'noise(scaleX::1)', 'noise(1,,,)',
  ]) {
    const started = Date.now()
    let error = null
    try {
      compileDsl(program(call), registry)
    } catch (thrown) {
      error = thrown
    }
    assert.ok(error, `${call} was accepted`)
    assert.ok(Date.now() - started < 2000, `${call} took too long`)
    assert.ok(error instanceof DslError, `${call}: ${error?.name}: ${error?.message}`)
    assert.ok(!(error instanceof TypeError) && !(error instanceof RangeError), call)
    assert.equal(error.line, BODY_LINE, call)
    assert.match(error.message, /^<[^>]+>:\d+:\d+: .+$/, call)
  }
})

// The subchain parser must keep both keys of a well-formed argument list, with
// or without a trailing comma. The compiler flattens the block, so read the AST.
test('a well-formed subchain keeps its name and id', () => {
  for (const argument of ['name: "look"', 'name: "look",', 'id: "b1"', 'id: "b1",', 'id: "b1", name: "look",']) {
    const call = `noise(1).subchain(${argument}) { .invert() }`
    const ast = parseDsl(program(call))
    const subchain = ast.chains[0].calls.find((entry) => entry.kind === 'Subchain')
    assert.ok(subchain, call)
    assert.equal(subchain.name, argument.includes('name:') ? 'look' : null, call)
    assert.equal(subchain.id, argument.includes('id:') ? 'b1' : null, call)
  }
})

test('a malformed subchain argument is a located parse error', () => {
  rejects('noise(1).subchain(name: , id: "b") { .invert() }', ',', 24)
  // Column of the ')' that closes the subchain argument list.
  rejects('noise(1).subchain(name: "a", id:) { .invert() }', ')', 20)
})
