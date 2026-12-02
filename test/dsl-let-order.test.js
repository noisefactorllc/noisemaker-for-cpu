import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'

// Mirrors upstream commit 9cc041d0 (statement-order lets): a chain sees only
// the lets declared at or before its own statement index, a later let of the
// same name reassigns it for later chains, and reading a pending name reports
// S003. Lets may still refer to each other in any order.
const registry = createDefaultRegistry()

test('a chain uses the latest let declared before it, and reassignment is allowed', () => {
  const program = compileDsl(`
search synth
let x = 10
noise(scaleX: x).write(o0)
let x = 90
noise(scaleX: x).write(o1)
`, registry)
  assert.equal(program.chains[0].steps[0].params.scaleX, 10)
  assert.equal(program.chains[1].steps[0].params.scaleX, 90)
})

test('a chain reading a let declared by a later statement reports S003', () => {
  assert.throws(() => compileDsl(`
search synth
noise(scaleX: x).write(o0)
let x = 20
`, registry), (error) => error.message.includes("Variable used before assignment: 'x'"))
})

test('a let may reference a later let inside its value expression', () => {
  const program = compileDsl(`
search synth
let a = osc(type: oscKind.sine, speed: b)
let b = 5
noise(scaleX: a).write(o0)
`, registry)
  const descriptor = program.chains[0].steps[0].params.scaleX
  assert.equal(descriptor.type, 'Oscillator')
  assert.equal(descriptor.speed, 5)
})

test('a bare identifier naming a later let reports S003 at declaration', () => {
  assert.throws(() => compileDsl(`
search synth
let a = b
let b = 5
noise(scaleX: a).write(o0)
`, registry), (error) => error.message.includes("Variable used before assignment: 'b'"))
})

test('a value call may reference a later let in its arguments', () => {
  const program = compileDsl(`
search synth
let outer = osc(type: oscKind.sine, speed: inner)
let inner = osc(type: oscKind.tri, speed: 2)
noise(scaleX: outer).write(o0)
`, registry)
  const descriptor = program.chains[0].steps[0].params.scaleX
  assert.equal(descriptor.type, 'Oscillator')
  assert.equal(descriptor.oscType, 0)
  assert.equal(descriptor.speed.type, 'Oscillator')
  assert.equal(descriptor.speed.oscType, 1)
  assert.equal(descriptor.speed.speed, 2)
})

test('a cyclic let set fails with a cycle report', () => {
  assert.throws(() => compileDsl(`
search synth
let a = osc(type: oscKind.sine, speed: b)
let b = osc(type: oscKind.tri, speed: a)
noise(scaleX: a).write(o0)
`, registry), (error) => error.message.includes('Automation cycle detected: a -> b -> a'))
})

test('a let whose bare identifier names nothing resolvable reports S003 at declaration', () => {
  assert.throws(() => compileDsl(`
search synth
let y = x
noise().write(o0)
`, registry), (error) => error.message.includes("Variable used before assignment: 'x'"))
})

test('arithmetic refuses let names and non-numeric operands while literal arithmetic compiles', () => {
  for (const body of [
    'let n = 2\nnoise(scaleX: n + 1).write(o0)',
    'let n = 2\nlet m = n + 1\nnoise(scaleX: m).write(o0)',
    'let n = 2\nnoise(scaleX: 1 + n).write(o0)',
    'let n = 2\nnoise(scaleX: -n).write(o0)',
    'noise(scaleX: true + 1).write(o0)',
  ]) {
    assert.throws(
      () => compileDsl(`search synth, filter\n${body}\nrender(o0)`, registry),
      /Expected number/,
      body,
    )
  }

  assert.equal(compileDsl('search synth\nnoise(scaleX: 2 + 1).write(o0)\nrender(o0)', registry).chains[0].steps[0].params.scaleX, 3)
  assert.equal(compileDsl('search synth\nlet m = 2 * 3 - 1\nnoise(scaleX: m).write(o0)\nrender(o0)', registry).chains[0].steps[0].params.scaleX, 5)
  assert.equal(compileDsl('search synth\nlet n = 2\nnoise(scaleX: +n).write(o0)\nrender(o0)', registry).chains[0].steps[0].params.scaleX, 2)
})

test('arithmetic operand rules match the pinned authority compiler when NM_REFERENCE_ROOT is available', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  for (const body of [
    'let n = 2\nnoise(scaleX: n + 1).write(o0)',
    'let n = 2\nlet m = n + 1\nnoise(scaleX: m).write(o0)',
    'let n = 2\nnoise(scaleX: 1 + n).write(o0)',
    'let n = 2\nnoise(scaleX: -n).write(o0)',
    'noise(scaleX: true + 1).write(o0)',
  ]) {
    const source = `search synth, filter\n${body}\nrender(o0)`
    const refOutcome = reference.compile(source)
    assert.equal(refOutcome.accepted, false, `reference should reject: ${body}`)
    assert.ok(refOutcome.errors.some((message) => message.includes('Expected number')), `reference Expected number: ${body}`)
    assert.throws(() => compileDsl(source, registry), /Expected number/, body)
  }
  for (const [body, expected] of [
    ['noise(scaleX: 2 + 1).write(o0)', 3],
    ['let m = 2 * 3 - 1\nnoise(scaleX: m).write(o0)', 5],
    ['let n = 2\nnoise(scaleX: +n).write(o0)', 2],
  ]) {
    const source = `search synth, filter\n${body}\nrender(o0)`
    const refOutcome = reference.compile(source)
    assert.equal(refOutcome.accepted, true, `reference should accept: ${body}`)
    const rawRefVal = refOutcome.result.plans[0].chain[0].args.scaleX
    const refVal = rawRefVal && typeof rawRefVal === 'object' && '_varRef' in rawRefVal ? rawRefVal.value : rawRefVal
    const portVal = compileDsl(source, registry).chains[0].steps[0].params.scaleX
    assert.equal(portVal, expected, body)
    assert.equal(portVal, refVal, body)
  }
})
