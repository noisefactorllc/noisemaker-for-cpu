import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { isAutomationValue, resolveAutomationUniform } from '../src/runtime/automation.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

function createVec3ProbeEnv() {
  const registry = new EffectRegistry()
  registry.register(new EffectDefinition({
    namespace: 'probe',
    func: 'vecBound',
    kind: 'generator',
    params: {
      dir: { type: 'vec3', default: [0, 1, 0], min: -1, max: 1, uniform: 'dir' },
      spread: { type: 'vec3', default: [0, 0, 0], min: [-1, -2, -3], max: [1, 2, 3], uniform: 'spreadU' },
      raw: { type: 'vec3', default: [0, 0, 0], uniform: 'raw' },
      amount: { type: 'float', default: 0, min: -1, max: 1, uniform: 'amount' },
    },
    passes: [{ name: 'main', kernel: 'probe:vecBound' }],
  }))
  registry.register(new EffectDefinition({
    namespace: 'probe',
    func: 'vecIterated',
    kind: 'generator',
    iterated: true,
    params: {
      dir: { type: 'vec3', default: [0, 1, 0], min: -1, max: 1, uniform: 'dir' },
      iterationCount: { type: 'int', default: 3, min: 0, max: 10 },
    },
    passes: [{ name: 'main', program: 'vecIterated', outputs: { fragColor: 'outputTex' } }],
  }))

  let lastUniforms = null
  const iteratedSamples = []

  const kernels = new Map([
    ['probe:vecBound', (context, out) => {
      if (context.fragCoord[0] === 0.5 && context.fragCoord[1] === 0.5) {
        lastUniforms = {
          dir: Array.from(context.uniforms.dir),
          spreadU: Array.from(context.uniforms.spreadU),
          raw: Array.from(context.uniforms.raw),
          amount: context.uniforms.amount,
        }
      }
      out[0] = context.uniforms.dir[0]
      out[1] = context.uniforms.dir[1]
      out[2] = context.uniforms.dir[2]
      out[3] = 1
    }],
  ])

  const kernelFactories = new Map([
    ['probe/vecIterated:vecIterated', (bindings) => {
      iteratedSamples.push({ time: bindings.time, dir: Array.from(bindings.dir) })
      return (_context, out) => {
        out[0] = bindings.dir[0]
        out[1] = bindings.dir[1]
        out[2] = bindings.dir[2]
        out[3] = 1
      }
    }],
  ])

  return {
    registry,
    renderer: new CpuRenderer({ registry, kernels, kernelFactories }),
    get lastUniforms() { return lastUniforms },
    iteratedSamples,
  }
}

function assertCloseArray(actual, expected, tolerance = 1e-6, label = 'vec3') {
  assert.equal(actual.length, expected.length, `${label} length`)
  for (let i = 0; i < expected.length; i += 1) {
    assert.ok(
      Number.isFinite(actual[i]) && Math.abs(actual[i] - expected[i]) <= tolerance,
      `${label}[${i}]: expected ${expected[i]}, got ${actual[i]}`,
    )
  }
}

test('bound vec3 components keep oscillator descriptors for direct, let-bound, and nested forms', () => {
  const { registry } = createVec3ProbeEnv()

  const direct = compileDsl(
    'search probe\nvecBound(dir: vec3(0, osc(type: oscKind.saw), 0.5)).write(o0)\nrender(o0)',
    registry,
  )
  assert.deepEqual(direct.diagnostics, [])
  const dir = direct.chains[0].steps[0].params.dir
  assert.equal(dir.length, 3)
  assert.equal(dir[0], 0)
  assert.equal(isAutomationValue(dir[1]), true)
  assert.equal(dir[2], 0.5)

  const letComp = compileDsl(
    'search probe\nlet sweep = osc(type: oscKind.saw)\nvecBound(dir: vec3(0, sweep, 0)).write(o0)\nrender(o0)',
    registry,
  )
  assert.deepEqual(letComp.diagnostics, [])
  assert.equal(isAutomationValue(letComp.chains[0].steps[0].params.dir[1]), true)

  const letVec = compileDsl(
    'search probe\nlet d = vec3(0, osc(type: oscKind.saw), 0)\nvecBound(dir: d).write(o0)\nrender(o0)',
    registry,
  )
  assert.deepEqual(letVec.diagnostics, [])
  assert.equal(isAutomationValue(letVec.chains[0].steps[0].params.dir[1]), true)

  const nested = compileDsl(
    'search probe\nvecBound(dir: vec3(osc(type: oscKind.sine, min: osc(type: oscKind.saw), max: 1), 0, 0)).write(o0)\nrender(o0)',
    registry,
  )
  assert.deepEqual(nested.diagnostics, [])
  assert.equal(isAutomationValue(nested.chains[0].steps[0].params.dir[0].min), true)
})

test('invalid vec3 components still raise S002 and fall back to 0', () => {
  const { registry } = createVec3ProbeEnv()
  for (const component of ['"a"', 'undefinedName', 'true']) {
    const plan = compileDsl(`search probe\nvecBound(dir: vec3(0, ${component}, 0)).write(o0)\nrender(o0)`, registry)
    assert.ok(plan.diagnostics.some((diag) => diag.code === 'S002'), `S002 for ${component}`)
    assert.deepEqual(plan.chains[0].steps[0].params.dir, [0, 0, 0], `fallback for ${component}`)
  }
})

test('midi() and audio() inside vec3 warn and fall back to component defaults without S002', (t) => {
  const warnings = t.mock.method(console, 'warn', () => {})
  const { registry } = createVec3ProbeEnv()
  const plan = compileDsl(
    'search probe\nvecBound(dir: vec3(0, midi(channel: 1), audio(band: audioBand.low))).write(o0)\nrender(o0)',
    registry,
  )
  assert.equal(warnings.mock.callCount(), 2)
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(plan.chains[0].steps[0].params.dir, [0, 1, 0])
})

test('bound vec3 components evaluate per-component ranges and leave descriptors intact across renders', async () => {
  const env = createVec3ProbeEnv()

  const scalarRangeSrc = 'search probe\nvecBound(dir: vec3(0, osc(type: oscKind.saw), 0.5)).write(o0)\nrender(o0)'
  env.renderer.render(scalarRangeSrc, { width: 2, height: 2, time: 0.25 })
  assertCloseArray(env.lastUniforms.dir, [0, -0.5, 0.5], 1e-6, 'scalar range at 0.25')
  env.renderer.render(scalarRangeSrc, { width: 2, height: 2, time: 0.75 })
  assertCloseArray(env.lastUniforms.dir, [0, 0.5, 0.5], 1e-6, 'scalar range at 0.75')

  const perCompSrc = 'search probe\nvecBound(spread: vec3(osc(type: oscKind.saw), osc(type: oscKind.saw), osc(type: oscKind.saw))).write(o0)\nrender(o0)'
  env.renderer.render(perCompSrc, { width: 2, height: 2, time: 0.25 })
  assertCloseArray(env.lastUniforms.spreadU, [-0.5, -1, -1.5], 1e-6, 'per-component range at 0.25')
  await env.renderer.renderAsync(perCompSrc, { width: 2, height: 2, time: 0.75 })
  assertCloseArray(env.lastUniforms.spreadU, [0.5, 1, 1.5], 1e-6, 'per-component range at 0.75')

  const noRangeSrc = 'search probe\nvecBound(raw: vec3(osc(type: oscKind.saw), 7, 0)).write(o0)\nrender(o0)'
  env.renderer.render(noRangeSrc, { width: 2, height: 2, time: 0.25 })
  assertCloseArray(env.lastUniforms.raw, [0.25, 7, 0], 1e-6, 'unbounded vec3 at 0.25')

  const binding = 'osc(type: oscKind.sine, min: osc(type: oscKind.saw, max: 0.5), max: osc(type: oscKind.tri, min: 0.5))'
  const nestedSrc = `search probe\nvecBound(dir: vec3(${binding}, 0, 0), amount: ${binding}).write(o0)\nrender(o0)`
  for (const time of [0, 0.25, 0.5, 0.9]) {
    env.renderer.render(nestedSrc, { width: 2, height: 2, time })
    assert.ok(Math.abs(env.lastUniforms.dir[0] - env.lastUniforms.amount) < 1e-6, `nested matches scalar at t=${time}`)
  }

  // Iterated effects re-resolve bound vec3 components per iteration time.
  const iteratedSrc = 'search probe\nvecIterated(dir: vec3(osc(type: oscKind.saw), 0, 0), iterationCount: 3).write(o0)\nrender(o0)'
  env.renderer.render(iteratedSrc, { width: 2, height: 2, time: 0.5 })
  assert.equal(env.iteratedSamples.length, 3)
  assert.ok(env.iteratedSamples[0].dir[0] < env.iteratedSamples[1].dir[0])
  assert.ok(env.iteratedSamples[1].dir[0] < env.iteratedSamples[2].dir[0])
})

test('catalog vec3 effects accept bound components and render across times', () => {
  const registry = createDefaultRegistry()
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })

  const gradeProgram = [
    'search synth, filter',
    'let tint = osc(type: oscKind.saw)',
    'solid(color: [0.25, 0.25, 0.25]).grade(shadowTint: vec3(tint, 0.5, 0.5)).write(o0)',
    'render(o0)',
  ].join('\n')
  const gradePlan = compileDsl(gradeProgram, registry)
  assert.deepEqual(gradePlan.diagnostics, [])
  assert.equal(isAutomationValue(gradePlan.chains[0].steps[1].params.shadowTint[0]), true)

  const early = renderer.render(gradeProgram, { width: 4, height: 4, time: 0.1 })
  const late = renderer.render(gradeProgram, { width: 4, height: 4, time: 0.9 })
  assert.notDeepEqual(Array.from(early.toRgba8()), Array.from(late.toRgba8()))

  const litPlan = compileDsl(
    'search synth3d, render\nnoise3d().renderLit3d(translation: vec3(osc(type: oscKind.saw), 0.1425, 1)).write(o0)\nrender(o0)',
    registry,
  )
  assert.deepEqual(litPlan.diagnostics, [])
  assert.equal(isAutomationValue(litPlan.chains[0].steps[1].params.translation[0]), true)
})

// Upstream's expander maps each bound component through the consumer's declared
// range and leaves literals untouched, so a literal -0 must survive resolution
// with its sign and a scalar-range malformed osc must not turn a component NaN.
test('bound vec3 resolution preserves literal signs and non-finite components', () => {
  const env = createVec3ProbeEnv()
  const src = 'search probe\nvecBound(dir: vec3(osc(type: oscKind.saw), -0, 0.5)).write(o0)\nrender(o0)'
  env.renderer.render(src, { width: 2, height: 2, time: 0.25 })
  assert.equal(Object.is(env.lastUniforms.dir[0], -0.5), true)
  assert.equal(Object.is(env.lastUniforms.dir[1], -0), true)
  assert.equal(env.lastUniforms.dir[2], 0.5)

  // Non-finite oscillator fields are unreachable from the DSL (numberField
  // throws), so a host-built descriptor must fall back to finite defaults
  // rather than leaking NaN into a uniform component.
  const nanOsc = { type: 'Oscillator', oscType: 2, min: 0, max: NaN, speed: Infinity, offset: 0, seed: 0 }
  const resolved = resolveAutomationUniform([nanOsc, 1, 0], 0.25, { type: 'vec3', min: [0, 0, 0], max: [1, 1, 1] })
  for (const component of resolved) assert.equal(Number.isFinite(component), true)
})

test('a scalar binding on a vec3 parameter falls back to the whole default', () => {
  const { registry } = createVec3ProbeEnv()
  const plan = compileDsl('search probe\nvecBound(dir: osc(type: oscKind.saw)).write(o0)\nrender(o0)', registry)
  assert.ok(plan.diagnostics.some((diag) => diag.code === 'S002'))
  assert.deepEqual(plan.chains[0].steps[0].params.dir, [0, 1, 0])
})
