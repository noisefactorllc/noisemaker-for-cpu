import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

// Authored color/vector components must survive the whole lowering path
// (lexer -> validator -> compiler params -> uniform binding) untouched: no
// 8-bit rounding (Math.round(v * 255) / 255), no clamping to [0, 1], and no
// alpha channel loss or corruption for RGBA inputs.

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, filter') {
  return compileDsl(`search ${search}\nseed 3\n${body}\nrender(o0)`, registry)
}

function stepById(plan, id) {
  return plan.chains.flatMap((chain) => chain.steps).find((step) => step.definition?.id === id)
}

// Exact equality is the point: any 8-bit round trip or fround-to-byte would
// change these values, and assert.deepEqual on numbers is strict.
const EXACT = [
  ['direct vec3 on solid.color', 'solid(color: vec3(0.1, 0.2, 0.3)).write(o0)', 'synth/solid', 'color', [0.1, 0.2, 0.3]],
  ['direct vec4 on solid.color', 'solid(color: vec4(0.1, 0.2, 0.3, 0.5)).write(o0)', 'synth/solid', 'color', [0.1, 0.2, 0.3, 0.5]],
  ['array literal on solid.color', 'solid(color: [0.1, 0.2, 0.3]).write(o0)', 'synth/solid', 'color', [0.1, 0.2, 0.3]],
  ['direct vec4 on remap.zone0_bounds', 'remap(zone0_bounds: vec4(0.1, 0.2, 0.3, 0.5)).write(o0)', 'synth/remap', 'zone0_bounds', [0.1, 0.2, 0.3, 0.5]],
  ['array literal on remap.zone0_bounds', 'remap(zone0_bounds: [0.1, 0.2, 0.3, 0.5]).write(o0)', 'synth/remap', 'zone0_bounds', [0.1, 0.2, 0.3, 0.5]],
  ['HDR vec3 above 1.0 on solid.color', 'solid(color: vec3(1.5, 2.25, 3.75)).write(o0)', 'synth/solid', 'color', [1.5, 2.25, 3.75]],
  ['HDR vec4 above 1.0 on remap.zone0_bounds', 'remap(zone0_bounds: vec4(1.5, 2.25, 3.75, 0.25)).write(o0)', 'synth/remap', 'zone0_bounds', [1.5, 2.25, 3.75, 0.25]],
  ['HDR array literal on remap.zone0_bounds', 'remap(zone0_bounds: [1.5, 2.25, 3.75, 0.25]).write(o0)', 'synth/remap', 'zone0_bounds', [1.5, 2.25, 3.75, 0.25]],
]

const VIA_LET = [
  ['let vec3 on solid.color', 'let c = vec3(0.1, 0.2, 0.3)\nsolid(color: c).write(o0)', 'synth/solid', 'color', [0.1, 0.2, 0.3]],
  ['let vec4 on solid.color', 'let c = vec4(0.1, 0.2, 0.3, 0.5)\nsolid(color: c).write(o0)', 'synth/solid', 'color', [0.1, 0.2, 0.3, 0.5]],
  ['let array on solid.color', 'let a = [0.1, 0.2, 0.3]\nsolid(color: a).write(o0)', 'synth/solid', 'color', [0.1, 0.2, 0.3]],
  ['let vec4 on remap.zone0_bounds', 'let z = vec4(0.1, 0.2, 0.3, 0.5)\nremap(zone0_bounds: z).write(o0)', 'synth/remap', 'zone0_bounds', [0.1, 0.2, 0.3, 0.5]],
  ['let array on remap.zone0_bounds', 'let z = [0.1, 0.2, 0.3, 0.5]\nremap(zone0_bounds: z).write(o0)', 'synth/remap', 'zone0_bounds', [0.1, 0.2, 0.3, 0.5]],
  ['let alias chain vec4 on remap.zone0_bounds', 'let z = vec4(0.1, 0.2, 0.3, 0.5)\nlet w = z\nremap(zone0_bounds: w).write(o0)', 'synth/remap', 'zone0_bounds', [0.1, 0.2, 0.3, 0.5]],
  ['part-local vec4 on remap.zone0_bounds', 'part p {\n  let k = vec4(0.1, 0.2, 0.3, 0.5)\n  remap(zone0_bounds: k)\n}\nuse(p).write(o0)', 'synth/remap', 'zone0_bounds', [0.1, 0.2, 0.3, 0.5]],
  ['HDR let vec3 on solid.color', 'let c = vec3(1.5, 2.25, 3.75)\nsolid(color: c).write(o0)', 'synth/solid', 'color', [1.5, 2.25, 3.75]],
  ['HDR let vec4 on remap.zone0_bounds', 'let z = vec4(1.5, 2.25, 3.75, 0.25)\nremap(zone0_bounds: z).write(o0)', 'synth/remap', 'zone0_bounds', [1.5, 2.25, 3.75, 0.25]],
  ['HDR let array on solid.color', 'let a = [1.5, 2.25, 3.75]\nsolid(color: a).write(o0)', 'synth/solid', 'color', [1.5, 2.25, 3.75]],
]

for (const [label, body, id, param, expected] of [...EXACT, ...VIA_LET]) {
  test(`compile keeps exact components: ${label}`, () => {
    const plan = compileProgram(body)
    assert.deepEqual(plan.diagnostics, [], `${label}: unexpected diagnostics`)
    assert.deepEqual([...stepById(plan, id).params[param]], expected, label)
  })
}

test('float32 representability is the only tolerated difference', () => {
  const plan = compileProgram('remap(zone0_bounds: vec4(0.3333333333333333, 0.0000001, 1.1, 0.9)).write(o0)')
  assert.deepEqual(plan.diagnostics, [])
  const value = stepById(plan, 'synth/remap').params.zone0_bounds
  // Compilation mirrors authored doubles; it never rounds to 1/255 steps.
  assert.deepEqual([...value], [0.3333333333333333, 0.0000001, 1.1, 0.9])
  // 0.0000001 is far off the 8-bit grid, so a quantizing path would move it.
  assert.notEqual(value[1], Math.round(value[1] * 255) / 255)
})

test('alpha is preserved, not dropped or defaulted, for vec4 and array RGBA', () => {
  const vec4Plan = compileProgram('solid(color: vec4(0.1, 0.2, 0.3, 0.5)).write(o0)')
  assert.equal(stepById(vec4Plan, 'synth/solid').params.color.length, 4)
  assert.equal(stepById(vec4Plan, 'synth/solid').params.color[3], 0.5)

  const arrayPlan = compileProgram('let c = [0.1, 0.2, 0.3, 0.75]\nsolid(color: c).write(o0)')
  assert.equal(stepById(arrayPlan, 'synth/solid').params.color[3], 0.75)
})

// End of compilation: prove the uniform the kernel receives is the same array
// of doubles, so nothing quantizes between params and uniform binding.
function createProbeEnv() {
  const probeRegistry = new EffectRegistry()
  probeRegistry.register(new EffectDefinition({
    namespace: 'probe',
    func: 'colorProbe',
    kind: 'generator',
    params: {
      rgba: { type: 'color', default: [0, 0, 0, 1], uniform: 'rgba' },
      vec: { type: 'vec4', default: [0, 0, 0, 1], uniform: 'vecU' },
      bounds: { type: 'vec4', default: [0, 0, 1, 1], uniform: 'boundsU' },
    },
    passes: [{ name: 'main', kernel: 'probe:colorProbe' }],
  }))

  const seen = []
  const kernel = (context, out) => {
    seen.push({
      rgba: [...context.uniforms.rgba],
      vecU: [...context.uniforms.vecU],
      boundsU: [...context.uniforms.boundsU],
    })
    out[0] = 0
    out[1] = 0
    out[2] = 0
    out[3] = 1
  }
  const renderer = new CpuRenderer({
    registry: probeRegistry,
    kernels: new Map([['probe:colorProbe', kernel]]),
    kernelFactories: new Map(),
  })
  return { renderer, seen }
}

test('renderer binds authored color uniforms verbatim (direct, let-bound, HDR)', () => {
  const { renderer, seen } = createProbeEnv()
  const bodies = [
    ['direct', 'colorProbe(rgba: vec4(0.1, 0.2, 0.3, 0.5), vec: vec4(0.7, 0.8, 0.9, 0.4), bounds: [0.1, 0.2, 0.3, 0.5]).write(o0)', [0.1, 0.2, 0.3, 0.5], [0.7, 0.8, 0.9, 0.4], [0.1, 0.2, 0.3, 0.5]],
    ['let-bound', 'let a = vec4(0.1, 0.2, 0.3, 0.5)\nlet b = [0.7, 0.8, 0.9, 0.4]\ncolorProbe(rgba: a, vec: b, bounds: a).write(o0)', [0.1, 0.2, 0.3, 0.5], [0.7, 0.8, 0.9, 0.4], [0.1, 0.2, 0.3, 0.5]],
    ['HDR', 'colorProbe(rgba: vec4(1.5, 2.25, 3.75, 0.25), vec: [4.5, 0.125, 0.9, 1.75], bounds: vec4(2.5, 0.1, 0.2, 0.3)).write(o0)', [1.5, 2.25, 3.75, 0.25], [4.5, 0.125, 0.9, 1.75], [2.5, 0.1, 0.2, 0.3]],
  ]
  for (const [label, body, rgba, vecU, boundsU] of bodies) {
    seen.length = 0
    renderer.render(`search probe\nseed 3\n${body}\nrender(o0)`, { width: 1, height: 1 })
    assert.equal(seen.length, 1, `${label}: kernel did not run once`)
    assert.deepEqual(seen[0].rgba, rgba, `${label}: color uniform`)
    assert.deepEqual(seen[0].vecU, vecU, `${label}: vec4 uniform`)
    assert.deepEqual(seen[0].boundsU, boundsU, `${label}: bounds uniform`)
  }
})

test('catalog solid.color reaches the kernel bindings without 8-bit rounding', () => {
  const captured = []
  const renderer = new CpuRenderer({
    registry,
    kernels: new Map(),
    kernelFactories: new Map([['synth/solid:solid', ($bindings, runtime) => (context, out) => {
      runtime.beginPixel(context)
      captured.push([...$bindings.color])
      out[0] = 1
      out[1] = 0
      out[2] = 0
      out[3] = 1
    }]]),
  })

  renderer.render('search synth\nseed 3\nsolid(color: vec3(0.1, 0.2, 0.3)).write(o0)\nrender(o0)', { width: 1, height: 1 })
  renderer.render('search synth\nseed 3\nlet c = vec4(1.5, 2.25, 3.75, 0.25)\nsolid(color: c).write(o0)\nrender(o0)', { width: 1, height: 1 })

  assert.deepEqual(captured[0], [0.1, 0.2, 0.3])
  assert.deepEqual(captured[1], [1.5, 2.25, 3.75, 0.25])
  // 0.1 and 3.75 are off the 8-bit grid; quantization would shift both.
  for (const values of captured) {
    assert.notEqual(values[0], Math.round(values[0] * 255) / 255)
  }
})
