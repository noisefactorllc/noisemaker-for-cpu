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

// Whitespace is not a value: an empty argument stays an error however the
// author spaced it, and the reported position stays exact across line endings.
// Every malformed list above is written on one line with no blanks, so a blank
// or a line break inside the slot was untested. Only CRLF and LF advance lines
// (test/dsl_line_endings.test.js); a lone CR is one column of whitespace.
test('a blank or line break inside an empty argument keeps its located error', () => {
  rejects('noise( ,1)', ',')
  rejects('noise( ,,1)', ',', 7)
  rejects('noise(1,2, ,,3)', ',', 11)

  // A break inside the slot moves the report to the next line and its column 1;
  // LF and CRLF agree, and the column is counted from the start of that line.
  const slot = (eol) => {
    try {
      compileDsl(program('noise((' + eol + ',1)'), registry)
    } catch (error) {
      return [error.line, error.column]
    }
    return assert.fail('expected a rejection')
  }
  assert.deepEqual(slot('\n'), [BODY_LINE + 1, 1])
  assert.deepEqual(slot('\r\n'), [BODY_LINE + 1, 1])
  const cr = rejection('noise(\r,,1)')
  assert.deepEqual([cr.line, cr.column], [BODY_LINE, 8], 'a lone CR advances a column, never the line')
})

test('a well-formed multi-line argument list equals its single-line form', () => {
  const plain = params('noise(seed: 3, octaves: 4, scaleX: 75)')
  for (const eol of ['\n', '\r\n']) {
    const call = 'noise(' + eol + '  seed: 3,' + eol + '  octaves: 4,' + eol + '  scaleX: 75,' + eol + '  )'
    assert.deepEqual(params(call), plain, JSON.stringify(eol))
  }
})

// The value-nesting budget covers argument lists and array literals alike, and
// an over-deep list is a located DslError instead of a stack overflow.
test('deeply nested array literals stop at the nesting budget, not the stack', () => {
  const deep = (depth) => 'noise(' + '['.repeat(depth) + '1' + ']'.repeat(depth) + ')'
  const inner = (depth) => params(deep(depth))[0].type
  // One row past the budget: the innermost row is walked as an unusable element.
  assert.deepEqual(inner(511), [0])
  assert.throws(() => compileDsl(program(deep(512)), registry), (error) => {
    assert.ok(error instanceof DslError && !(error instanceof RangeError))
    assert.deepEqual([error.line, error.column], [BODY_LINE, 518])
    assert.match(error.message, /: Nesting exceeds the maximum depth of 512$/)
    return true
  })
  assert.throws(() => compileDsl(program(deep(2000)), registry), (error) => {
    assert.ok(error instanceof DslError && !(error instanceof RangeError))
    assert.match(error.message, /Nesting exceeds the maximum depth of 512$/)
    return true
  })
})
