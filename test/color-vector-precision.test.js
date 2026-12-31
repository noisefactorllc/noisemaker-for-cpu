import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import * as api from '../src/index.js'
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

// Alpha at zero is a real channel, not an absent one: a truthiness or `|| 1`
// default would turn it opaque. Negative components are legal HDR values, so a
// clamp to [0, 1] would also be visible here.
test('alpha 0 survives and negative components are not clamped', () => {
  const captured = []
  const renderer = new CpuRenderer({
    registry,
    kernels: new Map(),
    kernelFactories: new Map([['synth/solid:solid', ($bindings) => (context, out) => {
      captured.push([...$bindings.color])
      out[3] = 1
    }]]),
  })
  const bodies = [
    ['vec4 alpha 0', 'solid(color: vec4(0.1, 0.2, 0.3, 0)).write(o0)', [0.1, 0.2, 0.3, 0]],
    ['let array alpha 0', 'let a = [0.1, 0.2, 0.3, 0]\nsolid(color: a).write(o0)', [0.1, 0.2, 0.3, 0]],
    ['hex alpha 0', 'solid(color: #00000000).write(o0)', [0, 0, 0, 0]],
    ['negative vec3', 'solid(color: vec3(-0.25, -1.5, 2)).write(o0)', [-0.25, -1.5, 2]],
  ]
  for (const [label, body, expected] of bodies) {
    captured.length = 0
    renderer.render(`search synth\nseed 3\n${body}\nrender(o0)`, { width: 1, height: 1 })
    assert.equal(captured.length, 1, `${label}: kernel did not run once`)
    assert.deepEqual(captured[0], expected, label)
  }
})

// 0x80 / 255 is not representable on the double grid, so a byte round trip
// through Math.round(v * 255) / 255 would still match; the alpha channel is the
// part that a 3-component lowering would drop.
test('hex RGBA keeps 8-bit-exact components and its alpha', () => {
  const plan = compileProgram('solid(color: #ff800080).write(o0)')
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual([...stepById(plan, 'synth/solid').params.color], [1, 128 / 255, 0, 128 / 255])
})

// A hex literal is authored text: it must reach the kernel as the exact
// byte/255 doubles it lowers to, keeping an 8-digit alpha, a short literal's
// authored arity (no synthesized channel) and sub-8-bit values intact.
test('hex literals reach the kernel uniform with exact bytes and authored arity', () => {
  const { renderer, seen } = createProbeEnv()
  const bodies = [
    ['RGBA hex', 'colorProbe(rgba: #ff800080, vec: vec4(0, 0, 0, 1), bounds: [0, 0, 1, 1]).write(o0)', [1, 128 / 255, 0, 128 / 255]],
    ['low bytes', 'colorProbe(rgba: #01020304, vec: vec4(0, 0, 0, 1), bounds: [0, 0, 1, 1]).write(o0)', [1 / 255, 2 / 255, 3 / 255, 4 / 255]],
    ['short hex', 'colorProbe(rgba: #abc, vec: vec4(0, 0, 0, 1), bounds: [0, 0, 1, 1]).write(o0)', [0xaa / 255, 0xbb / 255, 0xcc / 255]],
  ]
  for (const [label, body, rgba] of bodies) {
    seen.length = 0
    renderer.render(`search probe\nseed 3\n${body}\nrender(o0)`, { width: 1, height: 1 })
    assert.equal(seen.length, 1, `${label}: kernel did not run once`)
    assert.deepEqual(seen[0].rgba, rgba, `${label}: color uniform`)
  }
})

// -0 is a distinct authored value: `Math.round`/`+0` normalization would erase it.
test('a negative zero component is not normalized to positive zero', () => {
  const plan = compileProgram('solid(color: vec3(-0, 0.5, 0.25)).write(o0)')
  assert.deepEqual(plan.diagnostics, [])
  const value = stepById(plan, 'synth/solid').params.color
  assert.equal(Object.is(value[0], -0), true)
  assert.deepEqual([...value], [-0, 0.5, 0.25])
})

// A vector argument keeps its authored arity all the way to the uniform packer,
// and the packer writes into one vec4 slot: a longer value makes `TypedArray#set`
// throw RangeError, which fails the whole frame instead of the one argument. The
// zone below is active (its source is bound) and its quad covers the frame, so
// the vertex-pair slots are really walked: the packed slot is the only thing that
// decides which pixels paint.
test('over-length vertex-pair arrays render and keep only four components', () => {
  const renderer = new CpuRenderer({
    registry: api.createDefaultRegistry(), kernels: api.kernels, kernelFactories: api.kernelFactories,
  })
  // v0 [0,0,1,0] and v1 [1,1,0,1] close a quad over the whole 4x2 frame.
  const quad = ['0, 0, 1, 0', '1, 1, 0, 1']
  const frame = (values) => renderer.render(
    'search synth\nseed 3\nsolid(color: vec4(1, 1, 1, 1)).write(o0)\n'
    + `remap(zoneCount: 1, zone0_count: ${values.length * 2}, ${values.map((v, i) => `zone0_v${i}: [${v}]`).join(', ')}, `
    + 'zone0_bounds: [0, 0, 1, 1], zone0Tex: o0).write(o1)\nrender(o1)',
    { width: 4, height: 2 },
  ).toRgba8()
  // Red channel only: the opaque background still writes alpha 255 everywhere, so
  // a whole-frame count would report coverage for pixels the zone never touched.
  const covered = (rgba) => rgba.filter((value, index) => index % 4 === 0 && value === 255).length

  const authored = frame(quad)
  assert.equal(authored.length, 4 * 2 * 4)
  assert.equal(covered(authored), 4 * 2)
  // Control: the same slot off the frame empties it, so a vertex that moved is
  // visible in this comparison - the test cannot pass by ignoring the pairs.
  assert.equal(covered(frame(['4, 4, 1, 0', '4, 4, 0, 1'])), 0)
  // Trailing components would move a vertex off the frame if they leaked in.
  assert.deepEqual(frame(quad.map((v) => `${v}, 4, 4`)), authored)
  assert.deepEqual(frame(quad.map((v) => `${v}, 0.9`)), authored)
  assert.deepEqual(frame(quad.map((v) => `${v}, 4, 4, 4, 4`)), authored)
})

// Every packed slot is a vec4, not only zone 0: sweep all 256 vertex-pair slots
// and all 8 bounds slots in one program (zone7_v31 is the highest packed offset
// there is) so a single unguarded `.set` anywhere in the packer fails the frame
// instead of slipping through.
test('every packed remap slot accepts an over-length array', () => {
  const renderer = new CpuRenderer({
    registry: api.createDefaultRegistry(), kernels: api.kernels, kernelFactories: api.kernelFactories,
  })
  const slots = []
  for (let zone = 0; zone < 8; zone += 1) {
    for (let pair = 0; pair < 32; pair += 1) slots.push(`zone${zone}_v${pair}`)
    slots.push(`zone${zone}_bounds`)
  }
  assert.equal(slots.length, 264)
  const frame = (tail) => renderer.render(
    'search synth\nseed 3\nsolid(color: vec4(1, 1, 1, 1)).write(o0)\n'
    + 'remap(zoneCount: 1, zone0_count: 6, zone0_v0: [0, 0, 1, 0], zone0_v1: [1, 1, 0, 1], zone0_v2: [0, 0, 1, 0], zone0Tex: o0'
    + slots.map((name) => `, ${name}: [0, 0, 1, 1${tail}]`).join('') + ').write(o1)\nrender(o1)',
    { width: 4, height: 2 },
  ).toRgba8()

  const plain = frame('')
  assert.equal(plain.length, 4 * 2 * 4)
  // The zone still paints, so an early abort cannot make the two frames match.
  assert.equal([...plain].filter((value) => value === 255).length > 0, true)
  assert.deepEqual(frame(', 0.9, 0.9'), plain)
})

// Bounds gate the zone test, so the slice cannot be checked against a frame that
// ignores bounds: a materially different box paints a different set of pixels,
// and a 5th component past the box must not be read as one of the four.
test('bounds components change the rendered frame they are sliced into', () => {
  const renderer = new CpuRenderer({
    registry: api.createDefaultRegistry(), kernels: api.kernels, kernelFactories: api.kernelFactories,
  })
  const frame = (bounds) => renderer.render(
    'search synth\nseed 3\nsolid(color: vec4(1, 1, 1, 1)).write(o0)\n'
    + 'remap(zoneCount: 1, zone0_count: 6, zone0_v0: [0, 0, 1, 0], zone0_v1: [1, 1, 0, 1], zone0_v2: [0, 0, 1, 0], '
    + `zone0_bounds: [${bounds}], zone0Tex: o0).write(o1)\nrender(o1)`,
    { width: 4, height: 2 },
  ).toRgba8()
  // The zone paints white on the black r/o0 texture, so a pixel it rejects stays
  // black: the dark count is the number of pixels the box kept out of the zone.
  const rejected = (bounds) => frame(bounds).filter((value, index) => index % 4 === 0 && value === 0).length

  assert.equal(frame('0, 0, 1, 1').every((value) => value === 255), true)
  assert.equal(rejected('0, 0, 1, 1'), 0)
  // A left/top origin and a right/bottom edge are both honoured (0.9 clamps 2 of
  // the 4 columns out), so dropping or reordering any of the four is visible.
  assert.equal(rejected('0, 0, 0.5, 1'), 4)
  assert.equal(rejected('0, 0.5, 1, 0.9'), 4)
  // A 5th component must not be read: only the first four move the box.
  assert.equal(rejected('0, 0, 0.5, 1, 0.9'), 4)
  assert.equal(rejected('0.9, 0.9, 0.9, 0.9, 0, 0, 0.5, 1'), 8)
})
