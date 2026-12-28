// Non-effect `let` bindings must not shadow catalog effect calls: a scalar,
// color, array or oscillator value bound to an effect's name still leaves that
// effect callable at the chain head and after a dot. An effect-bound let is a
// partial and expands wherever it is invoked. The pinned 2.x let contract keeps
// value bindings usable in value positions only.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

const compile = (body, search = 'synth, filter') =>
  compileDsl(`search ${search}\n${body}\nrender(o0)`, registry)

const ids = (compiled) => compiled.chains.map((chain) => chain.steps.map((step) => step.definition?.id ?? step.kind))
const stepFor = (compiled, effectId) =>
  compiled.chains.flatMap((chain) => chain.steps).find((step) => step.definition?.id === effectId)

test('scalar let named noise does not shadow the generator at the chain head', () => {
  const compiled = compile('let noise = 0.5\nnoise().write(o0)')
  assert.deepEqual(ids(compiled), [['synth/noise', 'write']])
  assert.deepEqual(compiled.diagnostics, [])
  // Non-vacuity: the effect ran with catalog defaults, not with a 0.5 argument.
  const noise = stepFor(compiled, 'synth/noise')
  assert.equal(noise.params.scaleX, 75)
  assert.equal(noise.params.seed, 1)
  assert.equal(noise.params.loopScale, 75)
})

test('scalar let named noise is still usable as a value in effect arguments', () => {
  const compiled = compile('let noise = 42\nnoise(seed: noise).write(o0)')
  assert.deepEqual(ids(compiled), [['synth/noise', 'write']])
  assert.equal(stepFor(compiled, 'synth/noise').params.seed, 42)
  assert.deepEqual(compiled.diagnostics, [])
})

test('scalar let named blur does not shadow the filter after a dot', () => {
  const compiled = compile('let blur = 0.25\nnoise().blur(radiusX: 3).write(o0)')
  assert.deepEqual(ids(compiled), [['synth/noise', 'filter/blur', 'write']])
  const blur = stepFor(compiled, 'filter/blur')
  assert.equal(blur.params.radiusX, 3)
  assert.equal(blur.params.radiusY, 5)
  assert.deepEqual(compiled.diagnostics, [])
})

test('scalar let named blur does not shadow the filter called at the chain head', () => {
  // A filter at the head is S005 whether or not a value let shares its name: the
  // let changes nothing, so both programs must fail identically.
  const headFailure = (body) => {
    try {
      compile(body)
    } catch (error) {
      return error
    }
    return assert.fail('expected the head-position filter to be refused')
  }
  const shadowed = headFailure('let blur = 0.25\nblur(radiusX: 3).write(o0)')
  const baseline = headFailure('blur(radiusX: 3).write(o0)')
  assert.equal(shadowed.code, 'S005', shadowed.message)
  assert.match(shadowed.message, /filter\/blur requires an input/)
  assert.equal(baseline.code, 'S005', baseline.message)
  assert.equal(shadowed.message, baseline.message.replace(':2:1', ':3:1'))
  // Without the filter in search, the same numeric let is not callable (S001).
  assert.throws(() => compile('let blur = 0.25\nblur(radiusX: 3).write(o0)', 'synth'), (error) => {
    assert.equal(error.code, 'S001', error.message)
    assert.match(error.message, /Binding "blur" is not callable/)
    return true
  })
})

test('color and array lets named solid do not shadow the generator', () => {
  const hex = compile('let solid = #00ff00\nsolid().write(o0)')
  assert.deepEqual(ids(hex), [['synth/solid', 'write']])
  assert.deepEqual(stepFor(hex, 'synth/solid').params.color, [0.5, 0.5, 0.5])
  assert.deepEqual(hex.diagnostics, [])

  const list = compile('let solid = [0.1, 0.2, 0.3]\nnoise().solid(color: solid).write(o0)')
  assert.deepEqual(ids(list), [['synth/noise', 'synth/solid', 'write']])
  assert.deepEqual(stepFor(list, 'synth/solid').params.color, [0.1, 0.2, 0.3])
  assert.deepEqual(list.diagnostics, [])
})

test('array let named osc2d does not shadow the generator at the chain head', () => {
  const head = compile('let osc2d = [1, 2]\nosc2d().write(o0)', 'synth')
  assert.deepEqual(ids(head), [['synth/osc2d', 'write']])
  // Non-vacuity: the array did not become the freq argument; the head call ran
  // with the catalog default of 5.
  assert.equal(stepFor(head, 'synth/osc2d').params.freq, 5)
  assert.deepEqual(head.diagnostics, [])
})

test('oscillator let named noise does not shadow the generator at the chain head', () => {
  const compiled = compile('let noise = osc(type: saw)\nnoise().write(o0)')
  assert.deepEqual(ids(compiled), [['synth/noise', 'write']])
  // Non-vacuity: the head call ran with catalog defaults, not the oscillator.
  const noise = stepFor(compiled, 'synth/noise')
  assert.equal(noise.params.scaleX, 75)
  assert.equal(noise.params.seed, 1)
  assert.deepEqual(compiled.diagnostics, [])

  // The same oscillator let is still a legal value in a value position, and it
  // reaches the step as an automation object rather than a scalar.
  const asArg = compile('let noise = osc(type: saw)\nnoise(scaleX: noise).write(o0)')
  assert.deepEqual(ids(asArg), [['synth/noise', 'write']])
  const scaleX = stepFor(asArg, 'synth/noise').params.scaleX
  assert.equal(scaleX.type, 'Oscillator')
  assert.equal(scaleX.oscType, 2)
  assert.deepEqual(asArg.diagnostics, [])
})

test('oscillator let named blur does not shadow the filter after a dot', () => {
  const compiled = compile('let blur = osc(type: tri)\nnoise().blur(radiusX: blur).write(o0)')
  assert.deepEqual(ids(compiled), [['synth/noise', 'filter/blur', 'write']])
  const blur = stepFor(compiled, 'filter/blur')
  // Non-vacuity: the segment ran as the catalog filter (radiusY keeps its
  // default of 5) while radiusX carried the oscillator value.
  assert.equal(blur.params.radiusY, 5)
  assert.equal(blur.params.radiusX.type, 'Oscillator')
  assert.equal(blur.params.radiusX.oscType, 1)
  assert.deepEqual(compiled.diagnostics, [])
})

test('effect-bound let expands the bound effect after a dot', () => {
  const compiled = compile('let t = blur(radiusX: 2)\nnoise().t(radiusY: 4).write(o0)')
  assert.deepEqual(ids(compiled), [['synth/noise', 'filter/blur', 'write']])
  const blur = stepFor(compiled, 'filter/blur')
  // Non-vacuity: the let's radiusX: 2 replaced the catalog default of 5, and the
  // call site's radiusY: 4 merged over the let rather than being dropped.
  assert.equal(blur.params.radiusX, 2)
  assert.equal(blur.params.radiusY, 4)
  assert.deepEqual(compiled.diagnostics, [])
})

test('effect-bound let expands the bound effect at the chain head', () => {
  const compiled = compile('let t = solid(color: #ff0000)\nt(alpha: 1 / 2).write(o0)', 'synth')
  assert.deepEqual(ids(compiled), [['synth/solid', 'write']])
  const solid = stepFor(compiled, 'synth/solid')
  assert.deepEqual(solid.params.color, [1, 0, 0])
  assert.equal(solid.params.alpha, 0.5)
  assert.deepEqual(compiled.diagnostics, [])

  const chained = compile('let t = solid(color: #ff0000)\nnoise(seed: 4).t(alpha: 1 / 2).write(o0)', 'synth')
  assert.deepEqual(ids(chained), [['synth/noise', 'synth/solid', 'write']])
  assert.deepEqual(stepFor(chained, 'synth/solid').params.color, [1, 0, 0])
  assert.equal(stepFor(chained, 'synth/solid').params.alpha, 0.5)
  assert.deepEqual(chained.diagnostics, [])
})

test('a chain let sharing an effect name still calls the effect, not the chain', () => {
  // A chain is not callable, so a multi-step let named after an effect leaves
  // that effect callable under its own name.
  const compiled = compile('let solid = noise(seed: 9).blur(radiusX: 4)\nsolid(color: #00ff00, alpha: 1 / 2).write(o0)')
  assert.deepEqual(ids(compiled), [['synth/solid', 'write']])
  const solid = stepFor(compiled, 'synth/solid')
  assert.deepEqual(solid.params.color, [0, 1, 0])
  assert.equal(solid.params.alpha, 0.5)
  assert.deepEqual(compiled.diagnostics, [])
})

test('value and chain lets with no matching effect stay non-callable', () => {
  // Non-vacuity for the positive cases: a value let with no matching effect is
  // still refused, and a multi-step chain let is not callable at all.
  assert.throws(() => compile('let t = 0.25\nnoise().t().write(o0)'), (error) => {
    assert.equal(error.code, 'S001', error.message)
    assert.match(error.message, /Binding "t" is not callable/)
    return true
  })
  assert.throws(() => compile('let t = noise(seed: 7).blur(radiusX: 4)\nt().write(o0)'), (error) => {
    assert.equal(error.code, 'S001', error.message)
    assert.match(error.message, /Binding "t" is not callable/)
    return true
  })
})
