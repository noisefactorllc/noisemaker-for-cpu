// Multi-output clear isolation on 2.x. The shipped 2.x compiler has no DSL-level
// `clear(oN)` call (S001: unknown effect) — clearing is the per-pass `clear`
// attachment contract. These tests pin that contract for multi-output steps: a
// pass that clears its own attachments must discard their prior contents without
// touching a sibling output written by another chain or a sibling texture
// declared by the same step, and a cleared buffer must read as transparent black
// rather than as whatever it held before.
import assert from 'node:assert/strict'
import test from 'node:test'

import { compileDsl, createDefaultRegistry, kernelFactories, kernels, CpuRenderer } from '../src/index.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'

const RED = [1, 0, 0, 1]
const GREEN = [0, 1, 0, 1]
const GREY = [0.5, 0.5, 0.5, 1]
const BLACK = [0, 0, 0, 0]

function constantFactory(color) {
  return function constantFactory() {
    return function constantKernel(context, out) {
      out.set(color, 0)
    }
  }
}

// Two-chunk MRT writer; `outputNames` (location-ascending) names each chunk.
function chunkFactory(first, second) {
  const factory = function chunkKernelFactory() {
    return function chunkKernel(context, out) {
      out.set(first, 0)
      out.set(second, 4)
    }
  }
  factory.outputNames = ['outA', 'outB']
  return factory
}

function emitFactory($bindings, runtime) {
  const sample = runtime.stdlib.texture
  return function emitKernel(context, out) {
    runtime.beginPixel(context)
    const source = sample($bindings.cTex, context.uv)
    out[0] = source[0]
    out[1] = source[1]
    out[2] = source[2]
    out[3] = source[3]
  }
}

// `clearOne` clears its own single fragment attachment inside a 2x2 viewport;
// `keepAll` is the same pass graph without the `clear` flag, so the pair proves
// the cleared texels came from the clear and not from the seed pass.
const CLEAR_STEP = (id, func, clear) => new EffectDefinition({
  id, namespace: 'test', func, kind: 'generator', starter: true, params: {},
  passes: [
    { name: 'seed', program: 'red', inputs: {}, outputs: { fragColor: 'outputTex' } },
    { name: 'paint', program: 'green', clear, viewport: { x: 0, y: 0, w: 2, h: 2 }, inputs: {}, outputs: { fragColor: 'outputTex' } },
  ],
  outputTex: 'outputTex',
})

// One multi-output fragment step: an MRT seed fills two attachments, a clearing
// MRT pass repaints both inside a 2x2 viewport, and a third declared texture
// (`texC`) is written by its own pass. `pairSibling` appends a pass that
// republishes `texC` as o0, so the surviving sibling is observable; `pairMrtClear`
// / `pairMrtKeep` stop after the MRT pass, so o0 IS that pass's `outA`
// destination and the cleared texels outside its viewport are observable.
const PAIR_TEXTURES = {
  texB: { width: 'screen', height: 'screen', format: 'rgba32f' },
  texC: { width: 'screen', height: 'screen', format: 'rgba32f' },
}
const pairPasses = (clear) => [
  { name: 'seedAB', program: 'mrtSeed', drawBuffers: 2, inputs: {}, outputs: { outA: 'outputTex', outB: 'texB' } },
  { name: 'seedC', program: 'grey', inputs: {}, outputs: { fragColor: 'texC' } },
  { name: 'clearAB', program: 'mrtClear', drawBuffers: 2, clear, viewport: { x: 0, y: 0, w: 2, h: 2 }, inputs: {}, outputs: { outA: 'outputTex', outB: 'texB' } },
]

const PAIR_STEPS = [
  new EffectDefinition({
    id: 'test/pairSibling', namespace: 'test', func: 'pairSibling', kind: 'generator', starter: true, params: {},
    textures: PAIR_TEXTURES,
    passes: [...pairPasses(true), { name: 'emitC', program: 'emit', inputs: { cTex: 'texC' }, outputs: { fragColor: 'outputTex' } }],
    outputTex: 'outputTex',
  }),
  new EffectDefinition({
    id: 'test/pairMrtClear', namespace: 'test', func: 'pairMrtClear', kind: 'generator', starter: true, params: {},
    textures: PAIR_TEXTURES,
    passes: pairPasses(true),
    outputTex: 'outputTex',
  }),
  new EffectDefinition({
    id: 'test/pairMrtKeep', namespace: 'test', func: 'pairMrtKeep', kind: 'generator', starter: true, params: {},
    textures: PAIR_TEXTURES,
    passes: pairPasses(false),
    outputTex: 'outputTex',
  }),
]

// Same graph as `pairMrtClear` / `pairMrtKeep` with one extra pass that
// republishes the MRT pass's second attachment (`texB`) as o0, so the `outB`
// destination of the clearing pass is observable on its own. Without this the
// outB attachment is written but never read, and a regression that clears only
// attachment 0 of the MRT destination list would go unnoticed.
const pairTexBPasses = (clear) => [
  ...pairPasses(clear),
  { name: 'emitB', program: 'emit', inputs: { cTex: 'texB' }, outputs: { fragColor: 'outputTex' } },
]

const PAIR_TEXB_STEPS = [
  new EffectDefinition({
    id: 'test/pairTexBClear', namespace: 'test', func: 'pairTexBClear', kind: 'generator', starter: true, params: {},
    textures: PAIR_TEXTURES,
    passes: pairTexBPasses(true),
    outputTex: 'outputTex',
  }),
  new EffectDefinition({
    id: 'test/pairTexBKeep', namespace: 'test', func: 'pairTexBKeep', kind: 'generator', starter: true, params: {},
    textures: PAIR_TEXTURES,
    passes: pairTexBPasses(false),
    outputTex: 'outputTex',
  }),
]

const KERNELS = new Map([
  ['test/clearOne:red', constantFactory(RED)],
  ['test/clearOne:green', constantFactory(GREEN)],
  ['test/keepAll:red', constantFactory(RED)],
  ['test/keepAll:green', constantFactory(GREEN)],
  ['test/pairSibling:grey', constantFactory(GREY)],
  ['test/pairSibling:emit', emitFactory],
  ['test/pairMrtClear:grey', constantFactory(GREY)],
  ['test/pairMrtKeep:grey', constantFactory(GREY)],
  ['test/pairTexBClear:grey', constantFactory(GREY)],
  ['test/pairTexBClear:emit', emitFactory],
  ['test/pairTexBKeep:grey', constantFactory(GREY)],
  ['test/pairTexBKeep:emit', emitFactory],
])
for (const id of ['test/pairSibling', 'test/pairMrtClear', 'test/pairMrtKeep', 'test/pairTexBClear', 'test/pairTexBKeep']) {
  KERNELS.set(`${id}:mrtSeed`, chunkFactory(RED, GREY))
  KERNELS.set(`${id}:mrtClear`, chunkFactory(GREEN, GREEN))
}

const SEARCH = 'search test, synth'
const WIDTH = 4
const HEIGHT = 4

// The test effects are registered alongside the shipped catalog so a mixed
// program (test step clearing o0, shipped `noise` writing o1) resolves through
// the real 2.x compiler and renderer.
function registry() {
  const merged = new EffectRegistry(createDefaultRegistry().list())
  for (const definition of [CLEAR_STEP('test/clearOne', 'clearOne', true), CLEAR_STEP('test/keepAll', 'keepAll', false), ...PAIR_STEPS, ...PAIR_TEXB_STEPS]) {
    merged.register(definition)
  }
  return merged
}

function renderer() {
  return new CpuRenderer({ registry: registry(), kernels, kernelFactories: new Map([...kernelFactories, ...KERNELS]) })
}

const program = (body, surface = 'o0') => `${SEARCH}\nseed 3\n${body}\nrender(${surface})`
const hex = (result) => Buffer.from(result.toRgba8()).toString('hex')

function pixelAt(surface, x, y) {
  const base = (y * surface.width + x) * 4
  return [...surface.data.slice(base, base + 4)]
}

function pixels(surface) {
  return [...Array(WIDTH * HEIGHT).keys()].map((index) => pixelAt(surface, index % WIDTH, Math.floor(index / WIDTH)))
}

function countColor(surface, color) {
  return pixels(surface).filter((pixel) => pixel.every((value, channel) => Math.abs(value - color[channel]) < 1e-6)).length
}

test('a clearing pass on o0 zeroes only its own texels and leaves o1 byte-identical', async () => {
  const body = 'clearOne().write(o0)\nnoise(seed: 1).write(o1)'
  const plan = compileDsl(program(body), registry())
  assert.deepEqual(plan.diagnostics, [])

  const result = await renderer().render(program(body), { width: WIDTH, height: HEIGHT })
  const o1solo = await renderer().render(program('noise(seed: 1).write(o1)', 'o1'), { width: WIDTH, height: HEIGHT })
  const o1shared = await renderer().render(program(body, 'o1'), { width: WIDTH, height: HEIGHT })
  assert.equal(hex(o1shared), hex(o1solo), 'writing a cleared o0 must not disturb o1')

  // Four painted texels stay green; the other twelve read transparent black
  // because the clearing pass discarded the red seed behind them.
  assert.equal(countColor(result.surface, GREEN), 4)
  assert.equal(countColor(result.surface, BLACK), WIDTH * HEIGHT - 4)
  // clearOne's two passes (seed, clearing paint) plus the shipped `noise` pass
  // writing o1, which is reached independently.
  assert.equal(result.stats.passes, 3)
})

test('the same step without the clear flag keeps the seeded red outside the viewport', async () => {
  const result = await renderer().render(program('keepAll().write(o0)'), { width: WIDTH, height: HEIGHT })
  const red = pixels(result.surface)
    .filter((pixel) => Math.abs(pixel[0] - RED[0]) < 1e-6 && Math.abs(pixel[1]) < 1e-6)
  assert.equal(red.length, WIDTH * HEIGHT - 4)
  assert.equal(result.stats.passes, 2)
})

test('reading a cleared buffer yields its cleared content, not the seed it discarded', async () => {
  const body = 'clearOne().write(o0)\nnoise(seed: 1).write(o1)\nread(o0).write(o2)'
  const plan = compileDsl(program(body, 'o2'), registry())
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(
    plan.chains.flatMap((chain) => chain.steps.filter((step) => step.kind === 'write').map((step) => step.surface)),
    ['o0', 'o1', 'o2'],
  )

  const cleared = await renderer().render(program(body, 'o0'), { width: WIDTH, height: HEIGHT })
  const copied = await renderer().render(program(body, 'o2'), { width: WIDTH, height: HEIGHT })
  const uncleared = await renderer().render(program('keepAll().write(o0)'), { width: WIDTH, height: HEIGHT })

  // The copy of the cleared o0 is byte-identical to o0 itself and differs from
  // the same step without the clear flag, so o2 read the cleared texels.
  assert.equal(hex(copied), hex(cleared))
  assert.notEqual(hex(copied), hex(uncleared))
  assert.equal(pixelAt(copied.surface, 3, 3).every((value) => Math.abs(value) < 1e-6), true)

  // The sibling written before the read is untouched by the read pass.
  const o1solo = await renderer().render(program('noise(seed: 1).write(o1)', 'o1'), { width: WIDTH, height: HEIGHT })
  const o1shared = await renderer().render(program(body, 'o1'), { width: WIDTH, height: HEIGHT })
  assert.equal(hex(o1shared), hex(o1solo))
})

test('a clearing multi-output fragment pass clears its own destinations without clearing a sibling texture of the same step', async () => {
  const options = { width: WIDTH, height: HEIGHT }

  // Sibling isolation: texC is declared by the same step but is not a
  // destination of the clearing MRT pass, so all sixteen texels still read grey.
  const sibling = await renderer().render(program('pairSibling().write(o0)'), options)
  assert.equal(countColor(sibling.surface, GREY), WIDTH * HEIGHT, `texC sibling clobbered: ${pixels(sibling.surface)}`)
  assert.equal(countColor(sibling.surface, BLACK), 0)
  assert.equal(sibling.stats.passes, 4)

  // The clearing MRT pass's own outA destination: the four viewport texels are
  // repainted green and the other twelve are transparent black, i.e. the red
  // seed was discarded everywhere outside the viewport.
  const cleared = await renderer().render(program('pairMrtClear().write(o0)'), options)
  assert.equal(countColor(cleared.surface, GREEN), 4)
  assert.equal(countColor(cleared.surface, BLACK), WIDTH * HEIGHT - 4)
  assert.equal(countColor(cleared.surface, RED), 0)
  // Authored y=0 is the bottom row; (3,0) is outside the 2x2 viewport, (0,3) inside.
  assert.deepEqual(pixelAt(cleared.surface, 3, 0), BLACK)
  assert.deepEqual(pixelAt(cleared.surface, 0, 3), GREEN)
  assert.equal(cleared.stats.passes, 3)

  // The identical pass graph without `clear` keeps the seeded red outside the
  // viewport, so the black above came from the clear flag and not from the seed.
  const kept = await renderer().render(program('pairMrtKeep().write(o0)'), options)
  assert.equal(countColor(kept.surface, RED), WIDTH * HEIGHT - 4)
  assert.equal(countColor(kept.surface, GREEN), 4)
  assert.equal(countColor(kept.surface, BLACK), 0)
  assert.deepEqual(pixelAt(kept.surface, 3, 0), RED)
  assert.equal(kept.stats.passes, 3)

  assert.notEqual(hex(cleared), hex(kept))
})

test('the clearing MRT pass also clears its second attachment, not just the first', async () => {
  const options = { width: WIDTH, height: HEIGHT }

  // o0 here is `texB`, the pass's location-1 destination (mrtSeed paints it
  // grey, mrtClear paints it green). Both attachments carry the same y-flip and
  // viewport, so a cleared texB reads transparent black outside the viewport
  // exactly like outA did.
  const cleared = await renderer().render(program('pairTexBClear().write(o0)'), options)
  assert.equal(countColor(cleared.surface, GREEN), 4, `texB viewport not green: ${pixels(cleared.surface)}`)
  assert.equal(countColor(cleared.surface, BLACK), WIDTH * HEIGHT - 4, `texB not cleared: ${pixels(cleared.surface)}`)
  assert.equal(countColor(cleared.surface, GREY), 0, `texB kept the seed: ${pixels(cleared.surface)}`)
  assert.deepEqual(pixelAt(cleared.surface, 3, 0), BLACK)
  assert.deepEqual(pixelAt(cleared.surface, 0, 3), GREEN)
  // seedAB, seedC, clearAB, emitB.
  assert.equal(cleared.stats.passes, 4)

  // Without the clear flag the same texB keeps the grey seed outside the
  // viewport, so the black above is caused by the clear, not by the seed pass.
  const kept = await renderer().render(program('pairTexBKeep().write(o0)'), options)
  assert.equal(countColor(kept.surface, GREY), WIDTH * HEIGHT - 4, `texB seed lost: ${pixels(kept.surface)}`)
  assert.equal(countColor(kept.surface, GREEN), 4)
  assert.equal(countColor(kept.surface, BLACK), 0)
  assert.deepEqual(pixelAt(kept.surface, 3, 0), GREY)
  assert.equal(kept.stats.passes, 4)

  assert.notEqual(hex(cleared), hex(kept))
})
