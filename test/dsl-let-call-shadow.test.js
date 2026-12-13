import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'

// Upstream resolveCall leaves a call unchanged when the name's symbol holds a
// value: `let noise = 5` leaves the noise effect callable, and the binding is
// substituted only in value positions. A callable partial or alias of the same
// name keeps the merge and rename behaviour. A binding name that answers no
// effect keeps refusing the call.
const registry = createDefaultRegistry()

const SHADOW_EFFECT = 'search synth, filter\nlet noise = 5\nnoise(scaleX: noise).write(o0)\nrender(o0)'
const SHADOW_FILTER = 'search synth, filter\nlet invert = 2\nnoise(scaleX: invert).invert().write(o0)\nrender(o0)'
const UNRESOLVED = 'search synth\nlet nope = 5\nnope(scaleX: 1).write(o0)\nrender(o0)'

test('a value let that shares an effect name leaves that effect callable', () => {
  const program = compileDsl(SHADOW_EFFECT, registry)
  const [noise, written] = program.chains[0].steps
  assert.equal(noise.kind, 'effect')
  assert.equal(noise.definition.id, 'synth/noise')
  assert.equal(noise.params.scaleX, 5)
  assert.equal(written.kind, 'write')
})

test('a value let that shares a filter name leaves that filter callable in a chain', () => {
  const program = compileDsl(SHADOW_FILTER, registry)
  const [noise, invert] = program.chains[0].steps
  assert.equal(noise.definition.id, 'synth/noise')
  assert.equal(noise.params.scaleX, 2)
  assert.equal(invert.kind, 'effect')
  assert.equal(invert.definition.id, 'filter/invert')
})

test('a value let binding that shares an effect name is still substituted in value positions', () => {
  const program = compileDsl(
    'search synth\nlet scale = 7\nnoise(scaleX: scale, scaleY: scale).write(o0)\nrender(o0)',
    registry,
  )
  const step = program.chains[0].steps[0]
  assert.equal(step.params.scaleX, 7)
  assert.equal(step.params.scaleY, 7)
})

test('a partial let of a shadowed effect name stays callable', () => {
  const program = compileDsl(
    'search synth\nlet noise = 5\nlet partial = noise(scaleX: 3)\npartial(scaleY: 9).write(o0)\nrender(o0)',
    registry,
  )
  const step = program.chains[0].steps[0]
  assert.equal(step.definition.id, 'synth/noise')
  assert.equal(step.params.scaleX, 3)
  assert.equal(step.params.scaleY, 9)
})

test('an alias let stays callable', () => {
  const program = compileDsl(
    'search synth\nlet alias = noise\nalias(scaleX: 4).write(o0)\nrender(o0)',
    registry,
  )
  const step = program.chains[0].steps[0]
  assert.equal(step.definition.id, 'synth/noise')
  assert.equal(step.params.scaleX, 4)
})

test('a value let that names no resolvable effect still refuses the call', () => {
  assert.throws(
    () => compileDsl(UNRESOLVED, registry),
    (error) => error.message.includes('Binding "nope" is not callable'),
  )
})

test('value let bindings that share an effect name match the pinned authority', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  for (const [source, expectedScale] of [[SHADOW_EFFECT, 5], [SHADOW_FILTER, 2]]) {
    const refOutcome = reference.compile(source)
    assert.equal(refOutcome.accepted, true, `reference should accept: ${source}`)
    const refChain = refOutcome.result.plans[0].chain
    const rawScale = refChain[0].args.scaleX
    const refScale = rawScale && typeof rawScale === 'object' && '_varRef' in rawScale ? rawScale.value : rawScale
    assert.equal(refScale, expectedScale)
    const portChain = compileDsl(source, registry).chains[0].steps
    assert.equal(refChain[0].op, 'synth.noise')
    assert.equal(portChain[0].definition.id, 'synth/noise')
    assert.equal(portChain[0].params.scaleX, refScale)
    if (refChain.length > 2) {
      assert.equal(refChain[1].op, 'filter.invert')
      assert.equal(portChain[1].definition.id, 'filter/invert')
    }
  }
  for (const source of [
    'search synth\nlet noise = 5\nlet partial = noise(scaleX: 3)\npartial(scaleY: 9).write(o0)\nrender(o0)',
    'search synth\nlet alias = noise\nalias(scaleX: 4).write(o0)\nrender(o0)',
  ]) {
    assert.equal(reference.compile(source).accepted, true, `reference should accept: ${source}`)
    assert.equal(compileDsl(source, registry).chains[0].steps[0].definition.id, 'synth/noise')
  }
  // Upstream reports "Unknown effect" for the same refusal; the port keeps its
  // not-callable message for a binding name no effect answers.
  assert.equal(reference.compile(UNRESOLVED).accepted, false)
  assert.throws(
    () => compileDsl(UNRESOLVED, registry),
    (error) => error.message.includes('Binding "nope" is not callable'),
  )
})
