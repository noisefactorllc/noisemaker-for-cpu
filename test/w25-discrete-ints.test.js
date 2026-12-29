import assert from 'node:assert/strict'
import test from 'node:test'

import { compileDsl } from '../src/dsl/compiler.js'
import { DISCRETE_INT_LIMIT, coerceDiscreteInt, coerceEvaluatedDiscreteInt, isValidDiscreteIntBound } from '../src/dsl/discrete-int.js'
import { createDefaultRegistry, kernelFactories } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { resolveAutomationUniform } from '../src/runtime/automation.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

const registry = createDefaultRegistry()

function registryWithSignedInt() {
  const custom = new EffectRegistry()
  for (const effect of registry.list()) custom.register(effect)
  custom.register(new EffectDefinition({
    namespace: 'user',
    func: 'signedInt',
    kind: 'filter',
    params: {
      val: { type: 'int', default: 0, min: -10, max: 10, uniform: 'val' },
    },
    passes: [{ name: 'main', program: 'main', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } }],
  }))
  return custom
}

function stepParams(compiled, effectId) {
  const step = compiled.chains[0].steps.find((entry) => entry.definition?.id === effectId)
  assert.ok(step, `expected step ${effectId}`)
  return step.params
}

test('coerceDiscreteInt enforces exact f32 integer bounds, rounds before clamping, and canonicalizes -0', () => {
  assert.equal(DISCRETE_INT_LIMIT, 2 ** 24)
  assert.equal(isValidDiscreteIntBound(0), true)
  assert.equal(isValidDiscreteIntBound(DISCRETE_INT_LIMIT - 1), true)
  assert.equal(isValidDiscreteIntBound(-(DISCRETE_INT_LIMIT - 1)), true)
  assert.equal(isValidDiscreteIntBound(DISCRETE_INT_LIMIT), false)
  assert.equal(isValidDiscreteIntBound(-DISCRETE_INT_LIMIT), false)
  assert.equal(isValidDiscreteIntBound(1.5), false)
  assert.equal(isValidDiscreteIntBound(NaN), false)

  // Ties toward +Infinity
  assert.deepEqual(coerceDiscreteInt(2.5, { min: -10, max: 10 }), { ok: true, rounded: 3, value: 3, outOfRange: false })
  assert.deepEqual(coerceDiscreteInt(-2.5, { min: -10, max: 10 }), { ok: true, rounded: -2, value: -2, outOfRange: false })
  const negHalf = coerceDiscreteInt(-0.5, { min: -10, max: 10 })
  assert.equal(negHalf.ok, true)
  assert.equal(Object.is(negHalf.rounded, 0), true)
  assert.equal(Object.is(negHalf.value, 0), true)
  const negZero = coerceDiscreteInt(-0, { min: -10, max: 10 })
  assert.equal(negZero.ok, true)
  assert.equal(Object.is(negZero.value, 0), true)

  // Round before clamping
  assert.deepEqual(coerceDiscreteInt(0.936, { min: 1, max: 10 }), { ok: true, rounded: 1, value: 1, outOfRange: false })
  assert.deepEqual(coerceDiscreteInt(0.168, { min: 1, max: 10 }), { ok: true, rounded: 0, value: 1, outOfRange: true })

  // Exact f32 boundary admission
  assert.equal(coerceDiscreteInt(DISCRETE_INT_LIMIT - 1, { min: 0, max: 10 }).ok, true)
  assert.equal(coerceDiscreteInt(16777215.4, { min: 0, max: 10 }).ok, true)
  assert.deepEqual(coerceDiscreteInt(-16777215.5, { min: -16777215, max: 10 }), {
    ok: true,
    rounded: -16777215,
    value: -16777215,
    outOfRange: false,
  })

  // An invalid declared bound is ignored, never snapped and never substituted:
  // a fractional bound has no exact integer clamp target, so it is dropped and
  // the value keeps its rounded form instead of being moved to ceil(min) or
  // floor(max). A value already inside the surviving bound is left alone.
  assert.deepEqual(coerceDiscreteInt(1.2, { min: 1.5, max: 10 }), { ok: true, rounded: 1, value: 1, outOfRange: false })
  assert.deepEqual(coerceDiscreteInt(1, { min: 1.5, max: 10 }), { ok: true, rounded: 1, value: 1, outOfRange: false })
  assert.deepEqual(coerceDiscreteInt(10.4, { min: 0, max: 10.5 }), { ok: true, rounded: 10, value: 10, outOfRange: false })
  assert.deepEqual(coerceDiscreteInt(11, { min: 0, max: 10.5 }), { ok: true, rounded: 11, value: 11, outOfRange: false })
  assert.deepEqual(coerceDiscreteInt(0, { min: -0.5, max: 0.5 }), { ok: true, rounded: 0, value: 0, outOfRange: false })
  assert.equal(Object.is(coerceDiscreteInt(0, { min: -0.5, max: 0.5 }).value, 0), true)

  // Dropping a fractional bound must not disable the bound that remains valid.
  assert.deepEqual(coerceDiscreteInt(11, { min: 1.5, max: 10 }), { ok: true, rounded: 11, value: 10, outOfRange: true })
  assert.deepEqual(coerceDiscreteInt(-3, { min: 0, max: 10.5 }), { ok: true, rounded: -3, value: 0, outOfRange: true })

  // Non-numeric, non-finite, and out-of-precision bounds (|bound| >= 2^24) are
  // ignored the same way; only a usable integral bound may clamp.
  assert.deepEqual(coerceDiscreteInt(-5, { min: DISCRETE_INT_LIMIT, max: 10 }), { ok: true, rounded: -5, value: -5, outOfRange: false })
  assert.deepEqual(coerceDiscreteInt(5, { min: 0, max: DISCRETE_INT_LIMIT }), { ok: true, rounded: 5, value: 5, outOfRange: false })
  assert.deepEqual(coerceDiscreteInt(5, { min: NaN, max: Infinity }), { ok: true, rounded: 5, value: 5, outOfRange: false })
  assert.deepEqual(coerceDiscreteInt(5, { min: '-4', max: '4' }), { ok: true, rounded: 5, value: 5, outOfRange: false })
  assert.deepEqual(coerceDiscreteInt(5, { min: null, max: undefined }), { ok: true, rounded: 5, value: 5, outOfRange: false })

  // Non-finite and |raw| >= 2^24 or |round(raw)| >= 2^24 reject fail-closed
  for (const bad of [16777215.5, -16777215.6, DISCRETE_INT_LIMIT, -DISCRETE_INT_LIMIT, NaN, Infinity, -Infinity, null, '3']) {
    const res = coerceDiscreteInt(bad, { min: -10, max: 10 })
    assert.equal(res.ok, false, `expected rejection for ${String(bad)}`)
  }
})

test('coerceEvaluatedDiscreteInt ignores invalid bounds and admits overflow only through a valid clamp target', () => {
  // The evaluated (per-frame) path applies the same bound admission rule as the
  // declared-argument path: a fractional or out-of-precision bound is ignored,
  // so a value inside the surviving window is never moved to ceil/floor of a
  // bound the author did not declare.
  assert.deepEqual(coerceEvaluatedDiscreteInt(1.2, { min: 1.5, max: 10 }), { ok: true, rounded: 1, value: 1, outOfRange: false })
  assert.deepEqual(coerceEvaluatedDiscreteInt(11, { min: 1.5, max: 10 }), { ok: true, rounded: 11, value: 10, outOfRange: true })
  assert.deepEqual(coerceEvaluatedDiscreteInt(2.5, { min: 0, max: 3 }), { ok: true, rounded: 3, value: 3, outOfRange: false })
  assert.deepEqual(coerceEvaluatedDiscreteInt(-1, { min: -0.5, max: 10 }), { ok: true, rounded: -1, value: -1, outOfRange: false })
  assert.deepEqual(coerceEvaluatedDiscreteInt(5, { min: 0, max: DISCRETE_INT_LIMIT }), { ok: true, rounded: 5, value: 5, outOfRange: false })

  // The evaluated path has no pre-clamp 2^24 gate: an overflow is accepted only
  // when a usable integer bound clamps it back into range, otherwise it fails
  // closed instead of returning an unrepresentable value.
  assert.deepEqual(coerceEvaluatedDiscreteInt(1e300, { min: 0, max: DISCRETE_INT_LIMIT - 1 }), {
    ok: true, rounded: 1e300, value: DISCRETE_INT_LIMIT - 1, outOfRange: true,
  })
  assert.deepEqual(coerceEvaluatedDiscreteInt(1e300, { min: 0, max: DISCRETE_INT_LIMIT }), { ok: false, reason: 'out-of-precision' })
  assert.deepEqual(coerceEvaluatedDiscreteInt(NaN, { min: 0, max: 3 }), { ok: false, reason: 'non-finite' })
  assert.deepEqual(coerceEvaluatedDiscreteInt('4', { min: 0, max: 3 }), { ok: false, reason: 'non-finite' })
})

test('DSL compiler rounds int literals, arithmetic, and let variables, canonicalizes -0, and rejects bad values with S016', () => {
  const custom = registryWithSignedInt()

  const rounded = compileDsl('search synth, filter\nnoise(octaves: 2.5, speed: -0).write(o0)\nrender(o0)', custom)
  assert.deepEqual(rounded.diagnostics, [])
  assert.equal(stepParams(rounded, 'synth/noise').octaves, 3)
  assert.equal(Object.is(stepParams(rounded, 'synth/noise').speed, 0), true)

  const signed = compileDsl('search synth, user\nsolid().signedInt(val: -2.5).write(o0)\nrender(o0)', custom)
  assert.deepEqual(signed.diagnostics, [])
  assert.equal(stepParams(signed, 'user/signedInt').val, -2)

  const negZeroFrac = compileDsl('search synth, user\nsolid().signedInt(val: -0.4).write(o0)\nrender(o0)', custom)
  assert.deepEqual(negZeroFrac.diagnostics, [])
  assert.equal(Object.is(stepParams(negZeroFrac, 'user/signedInt').val, 0), true)

  const withLet = compileDsl('search synth\nlet o = 2.6\nnoise(octaves: o).write(o0)\nrender(o0)', custom)
  assert.deepEqual(withLet.diagnostics, [])
  assert.equal(stepParams(withLet, 'synth/noise').octaves, 3)

  // Round before clamp: 0.6 -> 1 (in [1, 8], no S002); 0.4 -> 0 (clamped to 1 with S002 got 0)
  const inRange = compileDsl('search synth\nnoise(octaves: 0.6).write(o0)\nrender(o0)', custom)
  assert.deepEqual(inRange.diagnostics, [])
  assert.equal(stepParams(inRange, 'synth/noise').octaves, 1)

  const outOfRange = compileDsl('search synth\nnoise(octaves: 0.4).write(o0)\nrender(o0)', custom)
  assert.deepEqual(outOfRange.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)",
  }])
  assert.equal(stepParams(outOfRange, 'synth/noise').octaves, 1)

  // Non-finite and |round(x)| >= 2^24 throw S016 DslError with source line and never clamp
  for (const expr of ['16777215.5', '16777216', '-16777216', '1 / 0', '-1 / 0', '0 / 0']) {
    assert.throws(
      () => compileDsl(`search synth\nnoise(octaves: ${expr}).write(o0)\nrender(o0)`, custom),
      (err) => err?.code === 'S016' && err?.line === 2,
      `expected S016 on line 2 for ${expr}`,
    )
  }

  // let-bound non-finite also rejects with S016
  assert.throws(
    () => compileDsl('search synth\nlet s = 1 / 0\nnoise(octaves: s).write(o0)\nrender(o0)', custom),
    (err) => err?.code === 'S016' && err?.line === 3,
  )
})

test('DSL compiler enforces F11 integer coercion after random draw resolution (RR1-RR4, RP1-RP2, RA1-RA6)', () => {
  const custom = registryWithSignedInt()

  // RR1: rand(1, 5) on int param rounds to integer in [1, 5]
  const rr1 = compileDsl('search synth\nseed 7\nnoise(octaves: rand(1, 5)).write(o0)\nrender(o0)', custom)
  assert.deepEqual(rr1.diagnostics, [])
  const rr1Val = stepParams(rr1, 'synth/noise').octaves
  assert.equal(Number.isInteger(rr1Val), true)
  assert.ok(rr1Val >= 1 && rr1Val <= 5)

  // RR3: rand(0.5, 1.0) draws in [0.5, 1.0) -> rounds to 1 -> NO S002
  const rr3 = compileDsl('search synth\nseed 7\nnoise(octaves: rand(0.5, 1.0)).write(o0)\nrender(o0)', custom)
  assert.deepEqual(rr3.diagnostics, [])
  assert.equal(stepParams(rr3, 'synth/noise').octaves, 1)

  // RR4: rand(0, 0.4) draws in [0, 0.4) -> rounds to 0 -> clamped to 1 WITH S002
  const rr4 = compileDsl('search synth\nseed 7\nnoise(octaves: rand(0, 0.4)).write(o0)\nrender(o0)', custom)
  assert.equal(rr4.diagnostics.length, 1)
  assert.equal(rr4.diagnostics[0].code, 'S002')
  assert.equal(stepParams(rr4, 'synth/noise').octaves, 1)

  // RP1: pick(1.2, 2.6, 3.5) rounds chosen float
  const rp1 = compileDsl('search synth\nseed 7\nnoise(octaves: pick(1.2, 2.6, 3.5)).write(o0)\nrender(o0)', custom)
  assert.deepEqual(rp1.diagnostics, [])
  assert.ok([1, 3, 4].includes(stepParams(rp1, 'synth/noise').octaves))

  // RP2: pick(-2.5, -1.5, -0.5) rounds ties toward +Infinity and canonicalizes -0 to +0
  const seen = new Set()
  for (let seed = 1; seed <= 25; seed += 1) {
    const rp2 = compileDsl(`search synth, user\nseed ${seed}\nsolid().signedInt(val: pick(-2.5, -1.5, -0.5)).write(o0)\nrender(o0)`, custom)
    assert.deepEqual(rp2.diagnostics, [])
    const v = stepParams(rp2, 'user/signedInt').val
    assert.equal(Number.isInteger(v), true)
    if (v === 0) assert.equal(Object.is(v, 0), true)
    seen.add(v)
  }
  assert.deepEqual([...seen].sort((a, b) => a - b), [-2, -1, 0])

  // RA1-RA4: random arithmetic rounds to whole integer
  for (const expr of ['rand(1, 5) + 0.5', 'rand(1, 5) * 0.5', 'rand(1, 5) - 2.5', 'rand(1, 5) / 2']) {
    const res = compileDsl(`search synth, user\nseed 7\nsolid().signedInt(val: ${expr}).write(o0)\nrender(o0)`, custom)
    assert.deepEqual(res.diagnostics, [])
    const v = stepParams(res, 'user/signedInt').val
    assert.equal(Number.isInteger(v), true)
    if (v === 0) assert.equal(Object.is(v, 0), true)
  }

  // RA5: division by zero throws S016
  assert.throws(
    () => compileDsl('search synth\nseed 7\nnoise(octaves: rand(1, 5) / 0).write(o0)\nrender(o0)', custom),
    (err) => err?.code === 'S016',
  )

  // RA6: overflow >= 2^24 throws S016
  for (const expr of ['rand(1, 2) * 16777216', '16777215 + rand(0.5, 0.9)']) {
    assert.throws(
      () => compileDsl(`search synth\nseed 7\nnoise(octaves: ${expr}).write(o0)\nrender(o0)`, custom),
      (err) => err?.code === 'S016',
      `expected S016 for ${expr}`,
    )
  }
})

test('automation resolution rounds int uniforms (with and without choices) and canonicalizes -0', () => {
  const oscZero = { type: 'Oscillator', oscType: 0, min: 0, max: 0, speed: 1, offset: 0, seed: 1 }
  const val = resolveAutomationUniform(oscZero, 0, { type: 'int', min: -10, max: 10 })
  assert.equal(val, -10)

  const oscNegHalf = { type: 'Oscillator', oscType: 1, min: 0.49, max: 0.49, speed: 1, offset: 0, seed: 1 }
  const roundedNegZero = resolveAutomationUniform(oscNegHalf, 0, { type: 'int', min: -10, max: 10 })
  assert.equal(Object.is(roundedNegZero, 0), true)

  // Renderer resolves osc() on non-choice int param to an exact whole integer uniform
  const seenUniforms = []
  const custom = registryWithSignedInt()
  const customFactories = new Map(kernelFactories)
  customFactories.set('user/signedInt:main', (bindings) => {
    seenUniforms.push(bindings.val)
    return (_ctx, out) => { out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1 }
  })
  const renderer = new CpuRenderer({
    registry: custom,
    kernelFactories: customFactories,
  })
  const dsl = 'search synth, user\nsolid().signedInt(val: osc(oscKind.tri, min: 0.49, max: 0.51)).write(o0)\nrender(o0)'
  const frame = renderer.render(dsl, { width: 4, height: 4, time: 0.13 })
  assert.equal(frame.width, 4)
  assert.equal(seenUniforms.length, 1)
  assert.equal(Number.isInteger(seenUniforms[0]), true)
  assert.equal(Object.is(seenUniforms[0], 0), true)
})

test('authored functions resolve call seeds and frame state before integer coercion', () => {
  const renderer = new CpuRenderer({ registry, kernelFactories })
  const options = { width: 8, height: 8, frame: 3, time: 0.25 }
  const dynamic = `search synth
seed 5
let octaves = () => Math.sin(time) + 2.5
noise(octaves: octaves, ridges: () => frame % 2 > 0, seed: () => seed + 1).write(o0)
render(o0)`
  const literal = 'search synth\nnoise(octaves: 3, ridges: true, seed: 6).write(o0)\nrender(o0)'
  assert.deepEqual(renderer.render(dynamic, options).toRgba8(), renderer.render(literal, options).toRgba8())

  const large = 'search synth\nnoise(octaves: () => 16777216, seed: 6).write(o0)\nrender(o0)'
  const clamped = `search synth\nnoise(octaves: ${registry.get('synth', 'noise').params.octaves.max}, seed: 6).write(o0)\nrender(o0)`
  assert.deepEqual(renderer.render(large, options).toRgba8(), renderer.render(clamped, options).toRgba8())

  const seeded = 'search synth\nseed 5\nnoise(octaves: seed, seed: 6).write(o0)\nrender(o0)'
  const seededLiteral = 'search synth\nnoise(octaves: 5, seed: 6).write(o0)\nrender(o0)'
  assert.deepEqual(renderer.render(seeded, options).toRgba8(), renderer.render(seededLiteral, options).toRgba8())
})

test('direct EffectDefinition.normalizeArguments enforces |value| < 2^24 and canonicalizes -0 for int params', () => {
  const def = new EffectDefinition({
    namespace: 'user',
    func: 'wideInt',
    kind: 'filter',
    params: {
      count: { type: 'int', default: 0, uniform: 'count' },
    },
    passes: [{ name: 'main', program: 'main', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } }],
  })
  const negZero = def.normalizeArguments([{ name: 'count', value: -0 }])
  assert.equal(Object.is(negZero.count, 0), true)
  assert.equal(def.normalizeArguments([{ name: 'count', value: DISCRETE_INT_LIMIT - 1 }]).count, DISCRETE_INT_LIMIT - 1)
  assert.throws(() => def.normalizeArguments([{ name: 'count', value: DISCRETE_INT_LIMIT }]), RangeError)
  assert.throws(() => def.normalizeArguments([{ name: 'count', value: -DISCRETE_INT_LIMIT }]), RangeError)
})

test('authored integer functions cannot resize allocated particle or volume textures', () => {
  const renderer = new CpuRenderer({ registry, kernelFactories })
  for (const [body, id, name] of [
    ['solid().pointsEmit(stateSize: () => 128).pointsRender()', 'render/pointsEmit', 'stateSize'],
    ['noise3d(volumeSize: () => 8).render3d()', 'synth3d/noise3d', 'volumeSize'],
  ]) {
    const plan = compileDsl(`search synth, synth3d, render\n${body}.write(o0)\nrender(o0)`, registry)
    const step = plan.chains[0].steps.find((step) => step.definition?.id === id)
    const descriptor = step.params[name]
    for (const frame of [0, 7]) {
      const values = renderer.effectParams(step, { frame, time: 0, seed: 1 })
      assert.equal(values[name], step.definition.params[name].default)
      assert.equal(step.params[name], descriptor)
    }
  }
})

test('a per-frame integer uniform resolves each frame while a sizing integer function keeps the texture size', () => {
  const renderer = new CpuRenderer({ registry, kernelFactories })
  const plan = compileDsl(
    'search synth, synth3d, render\nnoise3d(volumeSize: () => 8).render3d().write(o0)\nnoise(octaves: () => frame + 2).write(o1)\nrender(o0)',
    registry,
  )
  const steps = plan.chains.flatMap((chain) => chain.steps)
  const sizing = steps.find((step) => step.definition?.id === 'synth3d/noise3d')
  const perFrame = steps.find((step) => step.definition?.id === 'synth/noise')
  const defaultSize = sizing.definition.params.volumeSize.default
  for (const [frame, octaves] of [[1, 3], [4, 6]]) {
    const sizingValues = renderer.effectParams(sizing, { frame, time: 0, seed: 1 })
    const frameValues = renderer.effectParams(perFrame, { frame, time: 0, seed: 1 })
    assert.equal(sizingValues.volumeSize, defaultSize)
    assert.equal(typeof sizing.params.volumeSize, 'object')
    assert.equal(frameValues.octaves, octaves)
  }
})

test('seamless repeat uses the authored call seed and the current frame on every evaluation', () => {
  const renderer = new CpuRenderer({ registry, kernelFactories })
  for (const [expression, first, next] of [
    ['frame', 3, 10], ['() => frame + 0.5', 4, 10], ['seed', 5, 5], ['() => seed + 1', 6, 6],
  ]) {
    const source = `search synth, filter\nseed 5\nsolid().seamless(repeat: ${expression}).write(o0)\nrender(o0)`
    const plan = compileDsl(source, registry)
    const step = plan.chains[0].steps[1]
    const authored = step.params.repeat
    assert.equal(renderer.effectParams(step, { frame: 3, seed: 1 }).repeat, first)
    assert.equal(renderer.effectParams(step, { frame: DISCRETE_INT_LIMIT, seed: 1 }).repeat, next)
    assert.equal(step.params.repeat, authored)
  }
})
