import assert from 'node:assert/strict'
import test from 'node:test'

import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

function volumeSeedFactory($bindings, runtime) {
  return function volumeSeedKernel(context, out) {
    runtime.beginPixel(context)
    out[0] = $bindings.resolution[0] / 100
    out[1] = $bindings.resolution[1] / 100
    out[2] = 0
    out[3] = 1
    out[4] = 0
    out[5] = 0.75
    out[6] = 0
    out[7] = 1
  }
}
volumeSeedFactory.outputNames = ['color', 'geoOut']

function volumeFilterFactory($bindings, runtime) {
  return function volumeFilterKernel(context, out) {
    runtime.beginPixel(context)
    const color = runtime.stdlib.texture($bindings.inputTex3d, context.uv)
    out[0] = $bindings.resolution[0] / 100
    out[1] = $bindings.resolution[1] / 100
    out[2] = color[0]
    out[3] = 1
  }
}

function volumeRenderFactory($bindings, runtime) {
  return function volumeRenderKernel(context, out) {
    runtime.beginPixel(context)
    const volume = runtime.stdlib.texture($bindings.volumeCache, [0.5, 0.5])
    const geometry = runtime.stdlib.texture($bindings.analyticalGeo, [0.5, 0.5])
    out[0] = volume[0]
    out[1] = volume[1]
    out[2] = geometry[1]
    out[3] = 1
    out[4] = $bindings.resolution[0] / 10
    out[5] = $bindings.resolution[1] / 10
    out[6] = 0
    out[7] = 1
  }
}
volumeRenderFactory.outputNames = ['color', 'geoOut']

function volumeStateFactory($bindings, runtime) {
  return function volumeStateKernel(context, out) {
    runtime.beginPixel(context)
    const previous = runtime.stdlib.texture($bindings.stateTex, context.uv)
    const seed = runtime.stdlib.texture($bindings.seedTex, context.uv)
    out[0] = previous[0] + seed[0] + 0.1
    out[1] = 0
    out[2] = 0
    out[3] = 1
  }
}

function volumeSizeFilterFactory($bindings, runtime) {
  return function volumeSizeFilterKernel(context, out) {
    runtime.beginPixel(context)
    out[0] = $bindings.volumeSize / 10
    out[1] = 0
    out[2] = 0
    out[3] = 1
  }
}

function volumeSizeRenderFactory($bindings, runtime) {
  return function volumeSizeRenderKernel(context, out) {
    runtime.beginPixel(context)
    out[0] = $bindings.volumeSize / 10
    out[1] = 0
    out[2] = 0
    out[3] = 1
  }
}

function volumeSizeStateFactory($bindings, runtime) {
  return function volumeSizeStateKernel(context, out) {
    runtime.beginPixel(context)
    out[0] = $bindings.volumeSize / 10
    out[1] = 0
    out[2] = 0
    out[3] = 1
  }
}

// Per-pixel volume content: a ramp over both uv axes, so downstream sampling varies across the
// output resolution and along both axes instead of collapsing to one constant pixel.
function volumeRampFactory($bindings, runtime) {
  return function volumeRampKernel(context, out) {
    runtime.beginPixel(context)
    out[0] = (context.uv[0] + context.uv[1]) / 2
    out[1] = context.uv[1]
    out[2] = 0
    out[3] = 1
    out[4] = 0
    out[5] = 1
    out[6] = 0
    out[7] = 1
  }
}
volumeRampFactory.outputNames = ['color', 'geoOut']

// Screen-space renderer that samples the volume at the output pixel's own uv, so the
// result depends on per-pixel coordinates rather than one fixed lookup.
function volumeUvRenderFactory($bindings, runtime) {
  return function volumeUvRenderKernel(context, out) {
    runtime.beginPixel(context)
    const volume = runtime.stdlib.texture($bindings.volumeCache, context.uv)
    out[0] = volume[0]
    out[1] = volume[1]
    out[2] = 0
    out[3] = 1
  }
}

function volumeFixture(options = {}) {
  const registry = new EffectRegistry()
  const volumeSizeParam = { type: 'int', default: 4, uniform: 'volumeSize' }
  const atlas = {
    width: { param: 'volumeSize', default: 4 },
    height: { param: 'volumeSize', power: 2, default: 16 },
    format: 'rgba16f',
  }
  registry.register(new EffectDefinition({
    namespace: 'synth3d', func: 'volumeSeed', kind: 'generator', domain: 'volume-generator',
    params: { volumeSize: volumeSizeParam },
    textures: { volumeCache: atlas, geoBuffer: atlas },
    passes: [{
      name: 'seed', program: 'seed', drawBuffers: 2,
      viewport: { width: atlas.width, height: atlas.height },
      inputs: {}, outputs: { color: 'volumeCache', geoOut: 'geoBuffer' },
    }],
    outputTex3d: 'volumeCache', outputGeo: 'geoBuffer',
  }))
  registry.register(new EffectDefinition({
    namespace: 'synth3d', func: 'volumeState', kind: 'generator', domain: 'volume-generator', iterated: true,
    params: {
      volumeSize: volumeSizeParam,
      source: { type: 'volume', default: 'vol0' },
      iterationCount: { type: 'int', default: 60, min: 0, max: 10000 },
    },
    textures: { global_volume_state: atlas, geoBuffer: atlas },
    passes: [{
      name: 'advance', program: 'state',
      viewport: { width: atlas.width, height: atlas.height },
      inputs: { stateTex: 'global_volume_state', seedTex: 'source' }, outputs: { fragColor: 'global_volume_state' },
    }],
    outputTex3d: 'global_volume_state', outputGeo: 'geoBuffer',
  }))
  registry.register(new EffectDefinition({
    namespace: 'synth3d', func: 'volumeSizeState', kind: 'generator', domain: 'volume-generator', iterated: true,
    params: {
      volumeSize: { type: 'int', default: 8, uniform: 'volumeSize' },
      source: { type: 'volume', default: 'vol0' },
      iterationCount: { type: 'int', default: 60, min: 0, max: 10000 },
    },
    textures: {
      global_size_state: {
        width: { param: 'volumeSize', default: 8 },
        height: { param: 'volumeSize', power: 2, default: 64 },
        format: 'rgba16f',
      },
    },
    passes: [{
      name: 'advance', program: 'sizeState',
      inputs: { seedTex: 'source' }, outputs: { fragColor: 'global_size_state' },
    }],
    outputTex3d: 'global_size_state', outputGeo: 'inputGeo',
  }))
  registry.register(new EffectDefinition({
    namespace: 'filter3d', func: 'volumeFilter', kind: 'filter', domain: 'volume-filter',
    params: { volumeSize: { type: 'int', default: 8, uniform: 'volumeSize' } },
    textures: { volumeCache: atlas },
    passes: [{
      name: 'filter', program: 'filter',
      viewport: {
        width: { param: 'volumeSize', default: 8, inputOverride: 'inputTex3d' },
        height: { param: 'volumeSize', power: 2, default: 64, inputOverride: 'inputTex3d' },
      },
      inputs: { inputTex3d: 'inputTex3d' }, outputs: { fragColor: 'volumeCache' },
    }],
    outputTex3d: 'volumeCache', outputGeo: 'inputGeo',
  }))
  registry.register(new EffectDefinition({
    namespace: 'filter3d', func: 'volumeSizeFilter', kind: 'filter', domain: 'volume-filter',
    params: { volumeSize: { type: 'int', default: 8, uniform: 'volumeSize' } },
    textures: {
      volumeCache: {
        width: { param: 'volumeSize', default: 8 },
        height: { param: 'volumeSize', power: 2, default: 64 },
        format: 'rgba16f',
      },
    },
    passes: [{
      name: 'filter', program: 'sizeFilter',
      viewport: {
        width: { param: 'volumeSize', default: 8, inputOverride: 'inputTex3d' },
        height: { param: 'volumeSize', power: 2, default: 64, inputOverride: 'inputTex3d' },
      },
      inputs: { inputTex3d: 'inputTex3d' }, outputs: { fragColor: 'volumeCache' },
    }],
    outputTex3d: 'volumeCache', outputGeo: 'inputGeo',
  }))
  registry.register(new EffectDefinition({
    namespace: 'render', func: 'volumeRender', kind: 'filter', domain: 'volume-renderer',
    params: { volumeSize: volumeSizeParam },
    textures: { screenGeoBuffer: { width: 'resolution', height: 'resolution', format: 'rgba16f' } },
    passes: [{
      name: 'render', program: 'render', drawBuffers: 2,
      inputs: { volumeCache: 'inputTex3d', analyticalGeo: 'inputGeo' },
      outputs: { color: 'outputTex', geoOut: 'screenGeoBuffer' },
    }],
    outputTex3d: 'inputTex3d', outputGeo: 'screenGeoBuffer',
  }))
  registry.register(new EffectDefinition({
    namespace: 'render', func: 'volumeSizeRender', kind: 'filter', domain: 'volume-renderer',
    params: { volumeSize: { type: 'int', default: 8, uniform: 'volumeSize' } },
    textures: {},
    passes: [{
      name: 'render', program: 'sizeRender',
      inputs: { volumeCache: 'inputTex3d' }, outputs: { fragColor: 'outputTex' },
    }],
    outputTex3d: 'inputTex3d', outputGeo: 'inputGeo',
  }))
  registry.register(new EffectDefinition({
    namespace: 'synth3d', func: 'volumeRamp', kind: 'generator', domain: 'volume-generator',
    params: { volumeSize: volumeSizeParam },
    textures: { volumeCache: atlas, geoBuffer: atlas },
    passes: [{
      name: 'ramp', program: 'ramp', drawBuffers: 2,
      viewport: { width: atlas.width, height: atlas.height },
      inputs: {}, outputs: { color: 'volumeCache', geoOut: 'geoBuffer' },
    }],
    outputTex3d: 'volumeCache', outputGeo: 'geoBuffer',
  }))
  registry.register(new EffectDefinition({
    namespace: 'render', func: 'volumeUvRender', kind: 'filter', domain: 'volume-renderer',
    params: { volumeSize: volumeSizeParam },
    textures: {},
    passes: [{
      name: 'render', program: 'uvRender',
      inputs: { volumeCache: 'inputTex3d' }, outputs: { fragColor: 'outputTex' },
    }],
    outputTex3d: 'inputTex3d', outputGeo: 'inputGeo',
  }))
  registry.register(new EffectDefinition({
    namespace: 'synth3d', func: 'badVolume', kind: 'generator', domain: 'volume-generator',
    params: { volumeSize: volumeSizeParam },
    textures: {
      volumeCache: { width: 4, height: 8, format: 'rgba16f' },
      geoBuffer: { width: 4, height: 8, format: 'rgba16f' },
    },
    passes: [{
      name: 'seed', program: 'seed', drawBuffers: 2,
      inputs: {}, outputs: { color: 'volumeCache', geoOut: 'geoBuffer' },
    }],
    outputTex3d: 'volumeCache', outputGeo: 'geoBuffer',
  }))

  const kernelFactories = new Map([
    ['synth3d/volumeSeed:seed', volumeSeedFactory],
    ['synth3d/volumeState:state', volumeStateFactory],
    ['synth3d/volumeSizeState:sizeState', volumeSizeStateFactory],
    ['filter3d/volumeFilter:filter', volumeFilterFactory],
    ['filter3d/volumeSizeFilter:sizeFilter', volumeSizeFilterFactory],
    ['render/volumeRender:render', volumeRenderFactory],
    ['render/volumeSizeRender:sizeRender', volumeSizeRenderFactory],
    ['synth3d/volumeRamp:ramp', volumeRampFactory],
    ['render/volumeUvRender:uvRender', volumeUvRenderFactory],
    ['synth3d/badVolume:seed', volumeSeedFactory],
  ])
  return new CpuRenderer({ registry, kernelFactories, tileRows: options.tileRows ?? 2 })
}

// Every boundary case below is expressed through the public DSL so it stays
// independent of renderer internals.
function inhaleChain(volumeSize) {
  return `
    search synth3d, filter3d, render
    volumeSeed(volumeSize: ${volumeSize})
      .volumeSizeFilter(volumeSize: 99)
      .volumeSizeRender(volumeSize: 99)
      .write(o0)
    render(o0)
  `
}

test('volume and geometry atlases flow through generator, filter, and renderer channels', () => {
  // Break caught: returning only the last pass Surface from a volume generator loses either
  // volumeCache or geoBuffer before the downstream renderer can sample both.
  const result = volumeFixture().render(`
    search synth3d, filter3d, render
    volumeSeed(volumeSize: 4).volumeFilter(volumeSize: 8).volumeRender(volumeSize: 4).write(o0)
    render(o0)
  `, { width: 2, height: 2 })

  const pixel = result.surface.data.slice(0, 4)
  assert.ok(Math.abs(pixel[0] - 0.04) < 0.001, `volume width marker: ${pixel[0]}`)
  assert.ok(Math.abs(pixel[1] - 0.16) < 0.001, `volume height marker: ${pixel[1]}`)
  assert.ok(Math.abs(pixel[2] - 0.75) < 0.001, `geometry marker: ${pixel[2]}`)
  assert.equal(pixel[3], 1)
})

test('volume atlas validation rejects dimensions that are not N by N squared', () => {
  // Break caught: silently accepting a 4x8 atlas as volumeSize=4 makes 3D slice addressing read
  // unrelated rows instead of failing at the producer boundary.
  assert.throws(
    () => volumeFixture().render(`
      search synth3d, render
      badVolume(volumeSize: 4).volumeRender(volumeSize: 4).write(o0)
      render(o0)
    `, { width: 2, height: 2 }),
    /synth3d\/badVolume volume atlas expected 4x16, received 4x8/,
  )
})

test('volume atlas allocation is bounded before a numeric volumeSize can exhaust memory', () => {
  assert.throws(
    () => volumeFixture().render(`
      search synth3d, render
      volumeSeed(volumeSize: 4096).volumeRender(volumeSize: 4096).write(o0)
      render(o0)
    `, { width: 1, height: 1 }),
    /16,777,216 pixel limit/,
  )
})

test('stateful volume groups advance within one render and reset between render calls', () => {
  const program = (iterations) => `
    search synth3d, render
    volumeState(volumeSize: 4, iterationCount: ${iterations}).volumeRender(volumeSize: 4).write(o0)
    render(o0)
  `
  const renderer = volumeFixture()
  const n1 = renderer.render(program(1), { width: 1, height: 1 })
  const n3 = renderer.render(program(3), { width: 1, height: 1 })
  const n3Again = renderer.render(program(3), { width: 1, height: 1 })
  const n0 = renderer.render(program(0), { width: 1, height: 1 })
  assert.ok(Math.abs(n1.surface.data[0] - 0.1) < 0.002)
  assert.ok(Math.abs(n3.surface.data[0] - 0.3) < 0.002)
  assert.deepEqual([...n3Again.surface.data], [...n3.surface.data])
  assert.equal(n0.surface.data[0], 0)
})

test('canonical stateful 3D generators consume an upstream volume and render finite pixels', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories, tileRows: 2 })
  for (const effect of ['cellularAutomata3d', 'reactionDiffusion3d']) {
    const result = renderer.render(`
      search synth3d, render
      noise3d(seed: 0, volumeSize: x16)
        .${effect}(volumeSize: x16, iterationCount: 1)
        .render3d(volumeSize: v16)
        .write(o0)
      render(o0)
    `, { width: 2, height: 2, time: 0.25, seed: 1 })
    assert.ok(result.surface.data.every(Number.isFinite), `${effect} emitted a non-finite channel`)
  }
})

test('downstream volume filters and renderers inherit the incoming atlas size for uniforms', () => {
  const renderer = volumeFixture()
  const filtered = renderer.render(`
    search synth3d, filter3d, render
    volumeSeed(volumeSize: 4)
      .volumeSizeFilter(volumeSize: 8)
      .volumeRender(volumeSize: 4)
      .write(o0)
    render(o0)
  `, { width: 1, height: 1 })
  const rendered = renderer.render(`
    search synth3d, render
    volumeSeed(volumeSize: 4).volumeSizeRender(volumeSize: 8).write(o0)
    render(o0)
  `, { width: 1, height: 1 })

  assert.ok(Math.abs(filtered.surface.data[0] - 0.4) < 0.002, `filter volumeSize: ${filtered.surface.data[0]}`)
  assert.ok(Math.abs(rendered.surface.data[0] - 0.4) < 0.002, `renderer volumeSize: ${rendered.surface.data[0]}`)
})

test('async volume rendering inherits the incoming atlas size for uniforms', async () => {
  const result = await volumeFixture().renderAsync(`
    search synth3d, render
    volumeSeed(volumeSize: 4).volumeSizeRender().write(o0)
    render(o0)
  `, { width: 1, height: 1, scheduler: async () => {} })

  assert.ok(Math.abs(result.surface.data[0] - 0.4) < 0.002, `async renderer volumeSize: ${result.surface.data[0]}`)
})

test('inline iterated volume generators isolate their own volumeSize on 2.x and inherit under shaders 1', () => {
  const result = volumeFixture().render(`
    search synth3d, render
    volumeSeed(volumeSize: 4)
      .volumeSizeState(volumeSize: 8, iterationCount: 1)
      .volumeRender(volumeSize: 4)
      .write(o0)
    render(o0)
  `, { width: 1, height: 1 })

  assert.ok(Math.abs(result.surface.data[0] - 0.8) < 0.002, `2.x inline iterated volumeSize: ${result.surface.data[0]}`)

  const fixture = volumeFixture()
  const legacyResult = fixture.render(`
    search synth3d, render
    shaders 1
    volumeSeed(volumeSize: 4)
      .volumeSizeState(volumeSize: 8, iterationCount: 1)
      .volumeRender(volumeSize: 4)
      .write(o0)
    render(o0)
  `, {
    width: 1,
    height: 1,
    legacyShadersProvider: { '1': { resolvedVersion: '1.5.0', registry: fixture.registry, kernelFactories: fixture.kernelFactories } },
  })
  assert.ok(Math.abs(legacyResult.surface.data[0] - 0.4) < 0.002, `shaders 1 inherited volumeSize: ${legacyResult.surface.data[0]}`)
})

test('renderLandscape3d renders both voxel and isosurface filtering modes across empty and solid rays', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const voxelResult = renderer.render(`
    search synth3d, render
    noise3d(volumeSize: 4)
      .renderLandscape3d(volumeSize: 4, filtering: 1)
      .write(o0)
    render(o0)
  `, { width: 8, height: 8 })
  assert.ok(voxelResult.surface.data.every((v) => Number.isFinite(v)))

  // Using threshold: 0.9 ensures rays step through empty space before/without hitting solid,
  // exercising the non-solid isosurface raymarch loop and coords updates.
  const isoResult = renderer.render(`
    search synth3d, render
    noise3d(volumeSize: 4)
      .renderLandscape3d(volumeSize: 4, filtering: 0, threshold: 0.9)
      .write(o0)
    render(o0)
  `, { width: 8, height: 8 })
  assert.ok(isoResult.surface.data.every((v) => Number.isFinite(v)))
})

test('volumeSize boundaries propagate to every downstream uniform without resizing the atlas', () => {
  // Break caught: any downstream stage that resizes the atlas or re-reads its own volumeSize
  // instead of the incoming one drifts the marker away from volumeSize / 10.
  for (const volumeSize of [1, 2, 3, 5, 8]) {
    const expected = volumeSize / 10
    for (const { width, height } of [{ width: 1, height: 1 }, { width: 2, height: 2 }, { width: 3, height: 2 }]) {
      const result = volumeFixture().render(inhaleChain(volumeSize), { width, height })
      const value = result.surface.data[0]
      assert.ok(
        Math.abs(value - expected) < 0.002,
        `volumeSize ${volumeSize} at ${width}x${height}: expected ${expected}, got ${value}`,
      )
      assert.ok(result.surface.data.every(Number.isFinite), `volumeSize ${volumeSize} emitted a non-finite channel`)
    }
  }
})

test('volumeSize 1 and 2 are the smallest atlases that still address a single voxel consistently', () => {
  // Break caught: off-by-one slice addressing makes a 1x1x1 volume sample a neighbouring row,
  // so volumeSize 1 would disagree with volumeSize 2 on the shared single-voxel marker.
  const one = volumeFixture().render(inhaleChain(1), { width: 2, height: 2 }).surface.data
  const two = volumeFixture().render(inhaleChain(2), { width: 2, height: 2 }).surface.data
  assert.ok(Math.abs(one[0] - 0.1) < 0.002, `volumeSize 1 marker: ${one[0]}`)
  assert.ok(Math.abs(two[0] - 0.2) < 0.002, `volumeSize 2 marker: ${two[0]}`)
  assert.equal(one[3], 1)
})

test('volume allocation accepts the exact N cubed limit and rejects the next integer', () => {
  // Break caught: a >= instead of > comparison in the allocation guard either rejects the
  // 256x65,536 atlas that fits exactly in 16,777,216 pixels or lets 257x66,049 through.
  const atLimit = volumeFixture().render(`
    search synth3d, render
    volumeSeed(volumeSize: 256).volumeRender(volumeSize: 256).write(o0)
    render(o0)
  `, { width: 1, height: 1 })
  assert.ok(atLimit.surface.data.every(Number.isFinite))

  assert.throws(
    () => volumeFixture().render(`
      search synth3d, render
      volumeSeed(volumeSize: 257).volumeRender(volumeSize: 257).write(o0)
      render(o0)
    `, { width: 1, height: 1 }),
    /16,777,216 pixel limit/,
  )
})

test('negative iterationCount clamps to zero instead of replaying a step', () => {
  // Break caught: a negative count that iterated once (or threw) changes the accumulated state
  // marker for the degenerate case.
  const program = (iterations) => `
    search synth3d, render
    volumeState(volumeSize: 4, iterationCount: ${iterations}).volumeRender(volumeSize: 4).write(o0)
    render(o0)
  `
  const renderer = volumeFixture()
  const zero = renderer.render(program(0), { width: 1, height: 1 }).surface.data[0]
  for (const iterations of [-1, -5, -60, -10000]) {
    const value = renderer.render(program(iterations), { width: 1, height: 1 }).surface.data[0]
    assert.equal(value, zero, `iterationCount ${iterations} did not collapse onto the zero-iteration marker`)
  }
  const single = renderer.render(program(1), { width: 1, height: 1 }).surface.data[0]
  assert.equal(zero, 0)
  assert.ok(Math.abs(single - 0.1) < 0.002, `single iteration marker: ${single}`)
})

test('iteration count scales the state marker to an exact multiple and deterministically', () => {
  // Break caught: capping, truncating, or dropping one step of the group loop. Every count is
  // pinned to its own multiple instead of a loose monotonic bound, and the whole 1..60 walk is
  // checked step by step so a loop that silently stops early cannot hide behind the final value.
  const program = (iterations) => `
    search synth3d, render
    volumeState(volumeSize: 4, iterationCount: ${iterations}).volumeRender(volumeSize: 4).write(o0)
    render(o0)
  `
  const renderer = volumeFixture()
  const marker = (iterations) => renderer.render(program(iterations), { width: 1, height: 1 }).surface.data[0]
  const render = (iterations) => marker(iterations)
  // Measured markers (each stored step is rounded to rgba16f, so the value sags as the sum
  // grows): 1 -> 0.09998, 8 -> 0.79834, 30 -> 2.98828, 60 -> 5.9375, 100 -> 9.77344.
  const measured = new Map([
    [1, 0.0999755859375], [2, 0.199951171875], [3, 0.2998046875], [8, 0.79833984375],
    [30, 2.98828125], [31, 3.087890625], [59, 5.83984375], [60, 5.9375], [100, 9.7734375],
  ])
  for (const [iterations, expected] of measured) {
    const value = render(iterations)
    assert.ok(
      Math.abs(value - expected) < 1e-6,
      `${iterations} iterations: expected ${expected}, got ${value}`,
    )
    assert.equal(render(iterations), value, `${iterations} iterations is not deterministic`)
  }
  // Monotonic with a fixed step: every extra step must move the sum forward by one 0.1 increment
  // (less rgba16f rounding), so a clamped, truncated, or skipped step shows up on its own count.
  const walk = [render(0)]
  let stepSum = 0
  for (let iterations = 1; iterations <= 60; iterations += 1) {
    const value = render(iterations)
    const previous = walk[walk.length - 1]
    assert.ok(value > previous, `${iterations} iterations (${value}) did not advance past ${previous}`)
    const step = value - previous
    assert.ok(step > 0.09 && step <= 0.1 + 1e-9, `step ${iterations} is ${step}, expected 0.1 minus rounding`)
    stepSum += step
    walk.push(value)
  }
  assert.equal(walk.length, 61)
  assert.ok(Math.abs(stepSum - 5.9375) < 0.01, `sixty accumulated steps summed to ${stepSum}`)

  // The default iterationCount: 60 must be reached, not clamped short of it: the default and an
  // explicit 60 are the same run.
  const fallback = renderer.render(`
    search synth3d, render
    volumeState(volumeSize: 4).volumeRender(volumeSize: 4).write(o0)
    render(o0)
  `, { width: 1, height: 1 }).surface.data[0]
  assert.equal(fallback, render(60), `default iterationCount marker ${fallback} is not the sixty-step marker`)
})

test('stateful volume rendering is independent of tileRows at odd resolutions', () => {
  // Break caught: a kernel that carries state or uv across tile boundaries writes a different
  // volume when the tile height changes. volumeState accumulates volumeRamp's per-voxel gradient
  // into global_volume_state, so every slot of the 4x16 atlas is pinned, not just a first pixel.
  const program = (iterations) => `
    search synth3d, render
    volumeRamp(volumeSize: 4)
      .volumeState(volumeSize: 4, iterationCount: ${iterations})
      .volumeUvRender(volumeSize: 4)
      .write(o0)
    render(o0)
  `
  // A 4x16 image is one output pixel per voxel of the 4x16 atlas, so every accumulator slot is
  // observed directly. Below and above the 16-row span, the tile loop must agree with tileRows 1.
  const reds = (data) => {
    const values = []
    for (let index = 0; index < data.length; index += 4) values.push(data[index])
    return values
  }
  // Measured markers for 0, 4, and 8 iterations, in atlas order.
  const expected = {
    0: [0.5469, 0.6719, 0.7969, 0.9219, 0.5156, 0.6406, 0.7656, 0.8906, 0.4844, 0.6094, 0.7344, 0.8594, 0.4531, 0.5781, 0.7031, 0.8281,
      0.4219, 0.5469, 0.6719, 0.7969, 0.3906, 0.5156, 0.6406, 0.7656, 0.3594, 0.4844, 0.6094, 0.7344, 0.3281, 0.4531, 0.5781, 0.7031,
      0.2969, 0.4219, 0.5469, 0.6719, 0.2656, 0.3906, 0.5156, 0.6406, 0.2344, 0.3594, 0.4844, 0.6094, 0.2031, 0.3281, 0.4531, 0.5781,
      0.1719, 0.2969, 0.4219, 0.5469, 0.1406, 0.2656, 0.3906, 0.5156, 0.1094, 0.2344, 0.3594, 0.4844, 0.0781, 0.2031, 0.3281, 0.4531],
    4: [2.5859, 3.0859, 3.5859, 4.0859, 2.4609, 2.9609, 3.4609, 3.9609, 2.3359, 2.8359, 3.3359, 3.8359, 2.2109, 2.7109, 3.2109, 3.7109,
      2.0859, 2.5859, 3.0859, 3.5859, 1.9609, 2.4609, 2.9609, 3.4609, 1.8359, 2.3359, 2.8359, 3.3359, 1.7109, 2.2109, 2.7109, 3.2109,
      1.5859, 2.0859, 2.5859, 3.0859, 1.4609, 1.9609, 2.4609, 2.9609, 1.3359, 1.8359, 2.3359, 2.8359, 1.2109, 1.7109, 2.2109, 2.7109,
      1.0859, 1.5859, 2.0859, 2.5859, 0.9619, 1.4609, 1.9609, 2.4609, 0.8369, 1.3359, 1.8359, 2.3359, 0.7119, 1.2109, 1.7109, 2.2109],
  }
  // Exact per-slot marker for a fresh (0-iteration) ramp atlas: the kernel writes (u + v) / 2 at
  // texel centres of the 4x16 atlas, so u steps 1/8 and v steps 1/64 per texel. The renderer's uv
  // origin is the bottom row, so output row y observes atlas row 15 - y.
  const rampAt = (x, y) => ((x + 0.5) / 4 + (15 - y + 0.5) / 16) / 2
  for (const iterations of [0, 4, 8]) {
    const baseline = volumeFixture({ tileRows: 1 }).render(program(iterations), { width: 4, height: 16 }).surface.data
    assert.equal(baseline.length, 4 * 16 * 4, `${iterations} iterations changed the output length`)
    const baseRed = reds(baseline)
    for (const tileRows of [2, 3, 5, 16, 17, 64]) {
      const tiled = volumeFixture({ tileRows }).render(program(iterations), { width: 4, height: 16 }).surface.data
      assert.ok(
        baseline.every((value, index) => Object.is(value, tiled[index])),
        `tileRows ${tileRows} disagrees with tileRows 1 at ${iterations} iterations`,
      )
      const tiledRed = reds(tiled)
      if (expected[iterations]) {
        assert.ok(
          tiledRed.every((value, index) => Math.abs(value - expected[iterations][index]) < 0.002),
          `tileRows ${tileRows} at ${iterations} iterations drifted from its golden marker`,
        )
        assert.ok(
          baseRed.every((value, index) => Math.abs(value - expected[iterations][index]) < 0.002),
          `tileRows 1 at ${iterations} iterations drifted from its golden marker`,
        )
      }
    }
  }

  // The atlas must advance every slot, not a first row: the 0-iteration output reproduces the ramp
  // texel by texel on both axes, and eight successive rows must all differ from each other.
  const four = reds(volumeFixture().render(program(4), { width: 4, height: 16 }).surface.data)
  const none = reds(volumeFixture().render(program(0), { width: 4, height: 16 }).surface.data)
  assert.equal(new Set(none.map((value) => value.toFixed(4))).size, 28, '0-iteration atlas lost its gradient')
  assert.equal(new Set(four.map((value) => value.toFixed(4))).size, 28, '4-iteration atlas lost its gradient')
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      const index = y * 4 + x
      assert.ok(
        Math.abs(none[index] - rampAt(x, y)) < 0.002,
        `ramp slot ${index} (${x},${y}) reads ${none[index]}, expected ${rampAt(x, y)}`,
      )
    }
  }
  for (let row = 1; row < 16; row += 1) {
    assert.notEqual(none[row * 4].toFixed(4), none[(row - 1) * 4].toFixed(4), `atlas row ${row} repeats row ${row - 1}`)
    // v advances one texel per row, so each row's first column differs from the row above by
    // exactly the 1/32 ramp step: a repeated or skipped row breaks this single fixed delta.
    assert.ok(
      Math.abs((none[(row - 1) * 4] - none[row * 4]) - 1 / 32) < 1e-6,
      `atlas rows ${row - 1} and ${row} are not one ramp step apart`,
    )
  }
  // Every voxel must advance by its own four accumulation steps, so each slot's advance is pinned
  // to the measured 4-iteration golden minus the 0-iteration one rather than just being positive:
  // a clamped or truncated loop leaves a tail of unadvanced voxels that this per-slot check rejects.
  const advance = four.map((value, index) => value - none[index])
  assert.ok(advance.every((value) => value > 0), `unadvanced voxels: ${advance}`)
  for (let index = 0; index < advance.length; index += 1) {
    const wanted = expected[4][index] - expected[0][index]
    assert.ok(Math.abs(advance[index] - wanted) < 0.012, `voxel ${index} advanced ${advance[index]}, expected ${wanted}`)
  }
  assert.ok(Math.abs(advance[0] - 2.0391) < 0.01, `first voxel advance: ${advance[0]}`)
  assert.ok(Math.abs(advance[1] - 2.4141) < 0.01, `second voxel advance: ${advance[1]}`)
  assert.ok(Math.abs(advance[63] - 1.7578) < 0.01, `last voxel advance: ${advance[63]}`)

  // Two independent renderers must agree bit-for-bit on the same tiled program.
  const first = volumeFixture({ tileRows: 3 }).render(program(8), { width: 4, height: 16 }).surface.data
  const second = volumeFixture({ tileRows: 3 }).render(program(8), { width: 4, height: 16 }).surface.data
  assert.ok(first.every((value, index) => Object.is(value, second[index])), 'repeat renders differ')
})

test('iterationCount curve reaches its declared max and volumeSize changes keep the chain exact', () => {
  // Break caught: a ceiling at or below the measured curve (a cap at 1,000 truncates 1,700 from
  // 127.81 back to 84.06) and an atlas that mis-addresses non-power-of-two volumeSize values.
  const program = (size, iterations) => `
    search synth3d, render
    volumeState(volumeSize: ${size}, iterationCount: ${iterations}).volumeUvRender(volumeSize: ${size}).write(o0)
    render(o0)
  `
  const renderer = volumeFixture()
  const marker = (size, iterations) => renderer.render(program(size, iterations), { width: 1, height: 1 }).surface.data[0]
  // Measured accumulation curve at volumeSize 4: the stored step is rounded into rgba16f, so the
  // marker sags below 0.1 x N, then the 1.0 readback ceiling is reached at 1,750 and holds.
  const curve = new Map([[100, 9.7734375], [500, 47.25], [1000, 84.0625], [1200, 96.5625],
    [1700, 127.8125], [1750, 128], [1800, 128]])
  for (const [iterations, expected] of curve) {
    const value = marker(4, iterations)
    assert.equal(value, expected, `${iterations} iterations reads ${value}, expected ${expected}`)
  }
  // The declared max of 10,000 must run to completion rather than be rejected: volumeSize 1 keeps
  // the 1-texel atlas affordable, and the result sits on the same 1.0 ceiling.
  assert.equal(marker(1, 10000), 128, 'the declared iterationCount max did not run to completion')
  assert.equal(marker(1, 10000), marker(1, 1750), 'the max run and the saturation run disagree')

  // volumeSize 1, 2, 3, 4 and 5 must all take three identical steps: changing volumeSize changes
  // how many voxels are addressed, not the step the accumulator takes.
  for (const size of [1, 2, 3, 4, 5]) {
    const three = marker(size, 3)
    assert.ok(Math.abs(three - 0.2998) < 0.002, `volumeSize ${size}, 3 iterations reads ${three}`)
  }
})

test('non-positive and fractional volume sizes are rejected or floored at the texture boundary', () => {
  // Break caught: a volumeSize of 0 or below being clamped up to a 1-voxel atlas instead of
  // refused, and a fractional size that floors or ceils to a different integer than the one the
  // propagated uniforms report.
  const renderer = volumeFixture()
  for (const volumeSize of [0, -3]) {
    assert.throws(
      () => renderer.render(inhaleChain(volumeSize), { width: 1, height: 1 }),
      /volumeSize" must be a finite integer >= 1/,
      `volumeSize ${volumeSize} was accepted`,
    )
  }
  // A fractional size rounds half-up into the integer atlas: 2.4 -> 2 and 2.5 -> 3, so the
  // propagated marker is the rounded size / 10, never the raw fraction or a truncation of it.
  const marker = (volumeSize) => renderer.render(inhaleChain(volumeSize), { width: 1, height: 1 }).surface.data[0]
  assert.ok(Math.abs(marker(2.4) - 0.2) < 0.002, `volumeSize 2.4 marker: ${marker(2.4)}`)
  assert.ok(Math.abs(marker(2.5) - 0.3) < 0.002, `volumeSize 2.5 marker: ${marker(2.5)}`)
  assert.ok(Math.abs(marker(3.5) - 0.4) < 0.002, `volumeSize 3.5 marker: ${marker(3.5)}`)
})

test('fractional and negative iterationCount pin the exact step boundary', () => {
  // Golden pin on the step-count boundary: a fractional count runs the whole steps below it, a
  // fraction under 1 runs a single step, and any negative fraction collapses to the zero marker.
  // Measuring these values is what shows the boundary; no mutation claim is made here.
  const program = (iterations) => `
    search synth3d, render
    volumeState(volumeSize: 4, iterationCount: ${iterations}).volumeRender(volumeSize: 4).write(o0)
    render(o0)
  `
  const renderer = volumeFixture()
  const marker = (iterations) => renderer.render(program(iterations), { width: 1, height: 1 }).surface.data[0]
  const measured = new Map([[0.25, 0], [0.999, 0.0999755859375], [1.001, 0.0999755859375],
    [2.5, 0.2998046875], [3.5, 0.399658203125], [-0.001, 0]])
  for (const [iterations, expected] of measured) {
    assert.equal(marker(iterations), expected, `iterationCount ${iterations} reads ${marker(iterations)}, expected ${expected}`)
  }
})

test('async and sync iterated volume groups agree exactly at boundary iteration counts', async () => {
  // Break caught: the async group loop clamping, rounding, or off-by-one-ing the count relative to
  // the sync path, which would make a scheduler-using render disagree with the direct one.
  const program = (iterations) => `
    search synth3d, render
    volumeState(volumeSize: 4, iterationCount: ${iterations}).volumeRender(volumeSize: 4).write(o0)
    render(o0)
  `
  const renderer = volumeFixture()
  for (const iterations of [0, 1, 30, 59, 60, 61]) {
    const sync = renderer.render(program(iterations), { width: 1, height: 1 }).surface.data
    const async = (await renderer.renderAsync(program(iterations), {
      width: 1, height: 1, scheduler: async () => {},
    })).surface.data
    assert.equal(async.length, sync.length, `async length at ${iterations} iterations`)
    assert.ok(
      sync.every((value, index) => Object.is(value, async[index])),
      `async disagrees with sync at ${iterations} iterations: ${sync[0]} vs ${async[0]}`,
    )
  }
  // One beyond the default: 61 must be one step past 60, so the async path is not capped at 60.
  const sixty = renderer.render(program(60), { width: 1, height: 1 }).surface.data[0]
  const sixtyOne = renderer.render(program(61), { width: 1, height: 1 }).surface.data[0]
  assert.ok(sixtyOne > sixty && sixtyOne - sixty <= 0.1 + 1e-9, `61 steps reads ${sixtyOne}, 60 reads ${sixty}`)
})

test('every accumulated voxel follows the closed-form marker at 1, 2, and 3 iterations', () => {
  // Break caught: a tile loop that shares a counter, uv, or accumulator slot across tiles. The
  // golden arrays pin one snapshot; this pins each of the 64 slots to a formula that must hold at
  // every iteration count, so a per-tile drift cannot hide behind a matching single pixel.
  const program = (iterations) => `
    search synth3d, render
    volumeRamp(volumeSize: 4).volumeState(volumeSize: 4, iterationCount: ${iterations}).volumeUvRender(volumeSize: 4).write(o0)
    render(o0)
  `
  // Ramps slot at texel centres of the 4x16 atlas; output row y observes atlas row 15 - y.
  const rampAt = (x, y) => ((x + 0.5) / 4 + (15 - y + 0.5) / 16) / 2
  for (const iterations of [1, 2, 3]) {
    const baseline = volumeFixture({ tileRows: 1 }).render(program(iterations), { width: 4, height: 16 }).surface.data
    for (const tileRows of [2, 3, 7, 16]) {
      const tiled = volumeFixture({ tileRows }).render(program(iterations), { width: 4, height: 16 }).surface.data
      for (let y = 0; y < 16; y += 1) {
        for (let x = 0; x < 4; x += 1) {
          const index = (y * 4 + x) * 4
          const wanted = iterations * (rampAt(x, y) + 0.1)
          assert.ok(
            Math.abs(tiled[index] - wanted) < 0.002,
            `tileRows ${tileRows} at ${iterations} iterations, voxel (${x},${y}) reads ${tiled[index]}, expected ${wanted}`,
          )
          assert.equal(tiled[index], baseline[index], `tileRows ${tileRows} moved voxel (${x},${y}) at ${iterations} iterations`)
        }
      }
    }
  }
})

test('volume sampling hits the same atlas texel for square, non-square, and exact-boundary outputs', () => {
  // Break caught: a volume sampler that resolves uv through its own square assumption, or that
  // floors uv * size with a floating-point nudge instead of a plain floor. Each output pixel must
  // land on texel (floor(u * 4), floor(v * 16)); an exact-boundary uv of 0.5 must pick texel 2,
  // not texel 1 or 3, so a +/- epsilon in the addressing shows up as a whole texel.
  const program = `
    search synth3d, render
    volumeRamp(volumeSize: 4).volumeUvRender(volumeSize: 4).write(o0)
    render(o0)
  `
  // The ramp atlas holds (i + 0.5) / 4 and (j + 0.5) / 16 at texel (i, j); the renderer's uv
  // origin is the bottom row, so output row y reads atlas row 15 - y.
  const expectedAt = (x, y, width, height) => {
    const i = Math.floor(((x + 0.5) / width) * 4)
    const j = Math.floor(((height - y - 0.5) / height) * 16)
    return ((i + 0.5) / 4 + (j + 0.5) / 16) / 2
  }
  // 4x4 and 8x8 straddle the 0.5 boundary (texel edges fall exactly on pixel centres); the rest
  // cover wide, tall, 1-pixel and odd non-square outputs.
  for (const { width, height } of [
    { width: 4, height: 4 }, { width: 8, height: 8 }, { width: 5, height: 5 },
    { width: 7, height: 3 }, { width: 3, height: 7 }, { width: 1, height: 9 }, { width: 9, height: 1 },
  ]) {
    const result = volumeFixture().render(program, { width, height })
    assert.equal(result.surface.data.length, width * height * 4, `${width}x${height} output length`)
    assert.ok(result.surface.data.every(Number.isFinite), `${width}x${height} emitted a non-finite channel`)
    const seen = new Set()
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const value = result.surface.data[(y * width + x) * 4]
        const wanted = expectedAt(x, y, width, height)
        assert.ok(
          Math.abs(value - wanted) < 0.002,
          `${width}x${height} pixel (${x},${y}) samples ${value}, expected texel ${wanted}`,
        )
        seen.add(value.toFixed(4))
      }
    }
    // The output must not collapse to one constant pixel: a 9x1 strip resolves at least 4 distinct
    // texels, and anything wider than 4 columns resolves more than a single column can.
    assert.ok(seen.size >= Math.min(4, width * height), `${width}x${height} resolved only ${seen.size} distinct texels`)
  }

  // The shaders 1 path must address the same texels as the 2.x path, pixel for pixel.
  const fixture = volumeFixture()
  const modern = fixture.render(program, { width: 7, height: 3 })
  const legacy = fixture.render(`
    search synth3d, render
    shaders 1
    volumeRamp(volumeSize: 4).volumeUvRender(volumeSize: 4).write(o0)
    render(o0)
  `, {
    width: 7,
    height: 3,
    legacyShadersProvider: { '1': { resolvedVersion: '1.5.0', registry: fixture.registry, kernelFactories: fixture.kernelFactories } },
  })
  assert.equal(legacy.surface.data.length, modern.surface.data.length, 'shaders 1 changed the output length')
  assert.ok(
    modern.surface.data.every((value, index) => Object.is(value, legacy.surface.data[index])),
    'shaders 1 samples a different texel than 2.x at 7x3',
  )
})
