import assert from 'node:assert/strict'
import test from 'node:test'

import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { viewportSpan } from '../src/runtime/pass-runner.js'

function fillFactory($bindings, runtime) {
  return function fillKernel(context, out) {
    runtime.beginPixel(context)
    out[0] = $bindings.value
    out[1] = 0
    out[2] = 0
    out[3] = 1
  }
}

function addFactory($bindings, runtime) {
  const sample = runtime.stdlib.texture
  return function addKernel(context, out) {
    runtime.beginPixel(context)
    const color = sample($bindings.inputTex, context.uv)
    out[0] = color[0] + $bindings.amount
    out[1] = color[1]
    out[2] = color[2]
    out[3] = color[3]
  }
}

function compositeFactory($bindings, runtime) {
  const sample = runtime.stdlib.texture
  return function compositeKernel(context, out) {
    runtime.beginPixel(context)
    const original = sample($bindings.originalTex, context.uv)
    const processed = sample($bindings.processedTex, context.uv)
    out[0] = original[0] + processed[0]
    out[1] = 0
    out[2] = 0
    out[3] = 1
  }
}

function externalFactory($bindings, runtime) {
  const sample = runtime.stdlib.texture
  return function externalKernel(context, out) {
    runtime.beginPixel(context)
    runtime.writeColor(sample($bindings.imageTex, context.uv), out)
  }
}

function externalFilterFactory($bindings, runtime) {
  return function externalFilterKernel(context, out) {
    runtime.beginPixel(context)
    runtime.writeColor(runtime.stdlib.texture($bindings.imageTex, [0.5, 0.5]), out)
  }
}

function surfaceFallbackFactory($bindings, runtime) {
  const sample = runtime.stdlib.texture
  return function surfaceFallbackKernel(context, out) {
    runtime.beginPixel(context)
    const input = sample($bindings.inputTex, context.uv)
    const optional = sample($bindings.optionalTex, context.uv)
    out[0] = (input[0] + optional[0] * $bindings.optional_active) * $bindings.gain
    out[1] = 0
    out[2] = 0
    out[3] = 1
  }
}

// Writes two distinguishable RGBA chunks in one invocation; `outputNames` (location-ascending)
// is how the executor learns which chunk belongs to which declared GLSL output variable.
function mrtFactory($bindings, runtime) {
  return function mrtKernel(context, out) {
    runtime.beginPixel(context)
    out[0] = 0.125
    out[1] = 0.25
    out[2] = 0.375
    out[3] = 1
    out[4] = 0.625
    out[5] = 0.75
    out[6] = 0.875
    out[7] = 1
  }
}
mrtFactory.outputNames = ['outA', 'outB']

function combineFactory($bindings, runtime) {
  const sample = runtime.stdlib.texture
  return function combineKernel(context, out) {
    runtime.beginPixel(context)
    const a = sample($bindings.aTex, context.uv)
    const b = sample($bindings.bTex, context.uv)
    out[0] = a[0]
    out[1] = a[1]
    out[2] = b[0]
    out[3] = b[1]
  }
}

// Writes this pass's own destination resolution into red/green, proving texture-size resolution.
function writeResolutionFactory($bindings, runtime) {
  return function writeResolutionKernel(context, out) {
    runtime.beginPixel(context)
    out[0] = $bindings.resolution[0]
    out[1] = $bindings.resolution[1]
    out[2] = 0
    out[3] = 1
  }
}

function probeFactory($bindings, runtime) {
  const sample = runtime.stdlib.texture
  return function probeKernel(context, out) {
    runtime.beginPixel(context)
    const grid = sample($bindings.gridTex, context.uv)
    const agents = sample($bindings.agentsTex, context.uv)
    out[0] = grid[0]
    out[1] = agents[0]
    out[2] = 0
    out[3] = 1
  }
}

function writeTinyFactory($bindings, runtime) {
  return function writeTinyKernel(context, out) {
    runtime.beginPixel(context)
    out[0] = 0.00001
    out[1] = 0
    out[2] = 0
    out[3] = 1
  }
}

function copyFactory($bindings, runtime) {
  const sample = runtime.stdlib.texture
  return function copyKernel(context, out) {
    runtime.beginPixel(context)
    runtime.writeColor(sample($bindings.srcTex, context.uv), out)
  }
}

// Synthetic constant kernels for the blend/clear/viewport attachment fixtures.
function constantFactory(red, green) {
  return function constantKernelFactory() {
    return function constantKernel(context, out) {
      out[0] = red
      out[1] = green
      out[2] = 0
      out[3] = 1
    }
  }
}

// Two-chunk MRT writer; `outputNames` names each chunk's GLSL output variable.
function chunkFactory(first, second) {
  const factory = function chunkKernelFactory() {
    return function chunkKernel(context, out) {
      out.set(first, 0)
      out.set(second, 4)
    }
  }
  factory.outputNames = ['out0', 'out1']
  return factory
}

function pixelAt(surface, x, y) {
  const base = (y * surface.width + x) * 4
  return [...surface.data.slice(base, base + 4)]
}

function fixture() {
  const definitions = [
    new EffectDefinition({
      namespace: 'synth', func: 'fill', kind: 'generator', params: { value: { type: 'float', default: 0.1, uniform: 'value' } },
      passes: [{ name: 'render', program: 'fill', inputs: {}, outputs: { fragColor: 'outputTex' } }],
    }),
    new EffectDefinition({
      namespace: 'filter', func: 'optional', kind: 'mixer',
      params: {
        optional: { type: 'surface', default: 'none', colorModeUniform: 'optional_active' },
        value: { type: 'float', default: 1, uniform: 'gain' },
      },
      textures: { generatedOverlay: { width: 'screen', height: 'screen', format: 'rgba8' } },
      passes: [{ name: 'render', program: 'optional', inputs: { inputTex: 'inputTex', optionalTex: 'optional', overlayTex: 'generatedOverlay' }, uniforms: { gain: 'gain' }, outputs: { fragColor: 'outputTex' } }],
    }),
    new EffectDefinition({
      namespace: 'filter', func: 'multi', kind: 'filter', params: { amount: { type: 'float', default: 0.1, uniform: 'amount' } },
      passes: [
        { name: 'seed', program: 'add', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: '_state' } },
        { name: 'repeat', program: 'add', inputs: { inputTex: '_state' }, outputs: { fragColor: '_state' }, repeat: 2 },
        { name: 'composite', program: 'composite', inputs: { originalTex: 'inputTex', processedTex: '_state' }, outputs: { fragColor: 'outputTex' } },
      ],
      textures: { _state: { width: '50%', height: '50%', format: 'rgba16f' } },
    }),
    new EffectDefinition({
      namespace: 'synth', func: 'external', kind: 'generator', params: {}, externalTexture: 'imageTex',
      passes: [{ name: 'render', program: 'external', inputs: { imageTex: 'imageTex' }, outputs: { fragColor: 'outputTex' } }],
    }),
    new EffectDefinition({
      namespace: 'synth', func: 'externalFilter', kind: 'generator', params: {}, externalTexture: 'imageTex',
      passes: [{ name: 'render', program: 'externalFilter', inputs: { imageTex: 'imageTex' }, outputs: { fragColor: 'outputTex' } }],
    }),
    // String-valued repeat: a single pass reads and writes the reserved `inputTex` resource
    // slot itself (the one resource guaranteed pre-seeded before a single pass's first
    // iteration), so it ping-pongs across `iterations` runs; the final iteration's write
    // becomes the effect's result via the `lastOutput` fallback (no pass ever names its
    // output `outputTex`).
    new EffectDefinition({
      namespace: 'filter', func: 'repeatUniform', kind: 'filter',
      params: { iterations: { type: 'int', default: 3, uniform: 'iterations' } },
      passes: [
        {
          name: 'accumulate',
          program: 'add',
          inputs: { inputTex: 'inputTex' },
          outputs: { fragColor: 'inputTex' },
          uniforms: { amount: 0.125 },
          repeat: 'iterations',
        },
      ],
    }),
    // Conditional passes: exactly one of the two branches is active for a given `mode`.
    new EffectDefinition({
      namespace: 'filter', func: 'conditional', kind: 'filter',
      params: { mode: { type: 'int', default: 0, uniform: 'mode' } },
      passes: [
        {
          name: 'branchA', program: 'fill', inputs: {}, outputs: { fragColor: 'outputTex' },
          uniforms: { value: 0.25 }, conditions: { runIf: [{ uniform: 'mode', equals: 0 }] },
        },
        {
          name: 'branchB', program: 'fill', inputs: {}, outputs: { fragColor: 'outputTex' },
          uniforms: { value: 0.75 }, conditions: { runIf: [{ uniform: 'mode', equals: 1 }] },
        },
      ],
    }),
    // MRT: one pass writes two named destinations at once; a follow-up pass samples both.
    new EffectDefinition({
      namespace: 'filter', func: 'mrt', kind: 'filter', params: {},
      textures: {
        _texA: { width: 'input', height: 'input', format: 'rgba16f' },
        _texB: { width: 'input', height: 'input', format: 'rgba16f' },
      },
      passes: [
        { name: 'split', program: 'mrt', inputs: {}, outputs: { outA: '_texA', outB: '_texB' }, drawBuffers: 2 },
        { name: 'combine', program: 'combine', inputs: { aTex: '_texA', bTex: '_texB' }, outputs: { fragColor: 'outputTex' } },
      ],
    }),
    // MRT with mismatched declared destination sizes — must throw loudly, not scramble pixels.
    new EffectDefinition({
      namespace: 'filter', func: 'mrtMismatch', kind: 'filter', params: {},
      textures: {
        _texA: { width: 'input', height: 'input', format: 'rgba16f' },
        _texB: { width: 2, height: 2, format: 'rgba16f' },
      },
      passes: [
        { name: 'split', program: 'mrt', inputs: {}, outputs: { outA: '_texA', outB: '_texB' }, drawBuffers: 2 },
      ],
    }),
    // Object-shaped texture sizes: `_grid` via screenDivide, `_agents` via param.
    new EffectDefinition({
      namespace: 'filter', func: 'sizedScratch', kind: 'filter',
      params: {
        zoom: { type: 'int', default: 4, uniform: 'zoom' },
        stateSize: { type: 'int', default: 8, uniform: 'stateSize' },
      },
      textures: {
        _grid: { width: { screenDivide: 'zoom', default: 4 }, height: { screenDivide: 'zoom', default: 4 }, format: 'rgba16f' },
        _agents: { width: { param: 'stateSize', default: 8 }, height: { param: 'stateSize', default: 8 }, format: 'rgba16f' },
      },
      passes: [
        { name: 'writeGrid', program: 'writeResolution', inputs: {}, outputs: { fragColor: '_grid' } },
        { name: 'writeAgents', program: 'writeResolution', inputs: {}, outputs: { fragColor: '_agents' } },
        { name: 'probe', program: 'probe', inputs: { gridTex: '_grid', agentsTex: '_agents' }, outputs: { fragColor: 'outputTex' } },
      ],
    }),
    // rgba32f: both the scratch texture and outputTex stay full-precision end to end.
    new EffectDefinition({
      namespace: 'filter', func: 'highPrecision', kind: 'filter', params: {},
      textures: {
        _precise: { width: 'input', height: 'input', format: 'rgba32f' },
        outputTex: { width: 'input', height: 'input', format: 'rgba32f' },
      },
      passes: [
        { name: 'writePrecise', program: 'writeTiny', inputs: {}, outputs: { fragColor: '_precise' } },
        { name: 'readBack', program: 'copy', inputs: { srcTex: '_precise' }, outputs: { fragColor: 'outputTex' } },
      ],
    }),
    // Viewport w/h overriding texture dimensions, scale with clamp
    new EffectDefinition({
      namespace: 'filter', func: 'viewportScale', kind: 'filter', params: {},
      textures: {
        _scaled: { width: 'input', height: 'input', format: 'rgba16f' },
        outputTex: { width: 'input', height: 'input', format: 'rgba16f' },
      },
      passes: [
        {
          name: 'writeScaled',
          program: 'writeResolution',
          inputs: {},
          outputs: { fragColor: '_scaled' },
          viewport: { w: { scale: 0.5, clamp: { min: 8, max: 128 } }, h: { scale: 0.25 } },
        },
        { name: 'readBack', program: 'copy', inputs: { srcTex: '_scaled' }, outputs: { fragColor: 'outputTex' } },
      ],
    }),
    // Base fill then a viewport-boxed inset over the same attachment
    new EffectDefinition({
      namespace: 'filter', func: 'viewportBox', kind: 'filter', params: {},
      passes: [
        { name: 'base', program: 'fill', uniforms: { value: 0 }, inputs: {}, outputs: { fragColor: 'outputTex' } },
        { name: 'inset', program: 'fill', uniforms: { value: 1 }, clear: false, viewport: { x: 0, y: 0, w: 32, h: 32 }, inputs: {}, outputs: { fragColor: 'outputTex' } },
      ],
    }),
    // A viewport entirely past the attachment's right/top edges: every edge clamps
    // into an empty span, so no texel is rasterized and the base fill must survive.
    new EffectDefinition({
      namespace: 'filter', func: 'viewportOutside', kind: 'filter', params: {},
      passes: [
        { name: 'base', program: 'fill', uniforms: { value: 0 }, inputs: {}, outputs: { fragColor: 'outputTex' } },
        { name: 'outside', program: 'fill', uniforms: { value: 1 }, clear: false, viewport: { x: 96, y: 96, w: 16, h: 16 }, inputs: {}, outputs: { fragColor: 'outputTex' } },
      ],
    }),
    // A viewport that overhangs the attachment's right edge by more than its own
    // width: the reach must clamp to the attachment edge, so the box paints only
    // columns 6..7 and leaves everything left of it on the base fill.
    new EffectDefinition({
      namespace: 'filter', func: 'viewportOverhang', kind: 'filter',
      passes: [
        { name: 'base', program: 'fill', uniforms: { value: 0 }, inputs: {}, outputs: { fragColor: 'outputTex' } },
        { name: 'overhang', program: 'fill', uniforms: { value: 1 }, clear: false, viewport: { x: 6, y: 0, w: 16, h: 4 }, inputs: {}, outputs: { fragColor: 'outputTex' } },
      ],
    }),
    // A viewport whose origin sits left of the attachment and whose width reaches
    // back inside it: the left edge must clamp to 0 rather than clipping the box
    // away, so the full frame width is painted over the presented rows.
    new EffectDefinition({
      namespace: 'filter', func: 'viewportUnderhang', kind: 'filter',
      passes: [
        { name: 'base', program: 'fill', uniforms: { value: 0 }, inputs: {}, outputs: { fragColor: 'outputTex' } },
        { name: 'underhang', program: 'fill', uniforms: { value: 1 }, clear: false, viewport: { x: -6, y: 0, w: 16, h: 4 }, inputs: {}, outputs: { fragColor: 'outputTex' } },
      ],
    }),
    // A null viewport origin resolves to 0,0 like an omitted one
    new EffectDefinition({
      namespace: 'filter', func: 'viewportNullOrigin', kind: 'filter', params: {},
      passes: [
        { name: 'base', program: 'fill', uniforms: { value: 0 }, inputs: {}, outputs: { fragColor: 'outputTex' } },
        { name: 'inset', program: 'fill', uniforms: { value: 1 }, clear: false, viewport: { x: null, y: null, w: 16, h: 16 }, inputs: {}, outputs: { fragColor: 'outputTex' } },
      ],
    }),
    // Additive pass that also declares `clear`: the attachment starts transparent black,
    // so the prior contents must not survive into the blend.
    new EffectDefinition({
      id: 'test/blendClear', namespace: 'test', func: 'blendClear', kind: 'generator', starter: true, params: {},
      textures: { outputTex: { width: 'screen', height: 'screen', format: 'rgba16f' } },
      passes: [
        { name: 'seed', program: 'red', inputs: {}, outputs: { fragColor: 'outputTex' } },
        { name: 'draw', program: 'green', clear: true, blend: ['one', 'one'], inputs: {}, outputs: { fragColor: 'outputTex' } },
      ],
      outputTex: 'outputTex',
    }),
    // Additive pass confined to a viewport box: texels outside it stay untouched instead of
    // blending with themselves a second time.
    new EffectDefinition({
      id: 'test/blendViewport', namespace: 'test', func: 'blendViewport', kind: 'generator', starter: true, params: {},
      textures: { outputTex: { width: 'screen', height: 'screen', format: 'rgba16f' } },
      passes: [
        { name: 'seed', program: 'halfRed', inputs: {}, outputs: { fragColor: 'outputTex' } },
        { name: 'draw', program: 'halfGreen', blend: ['one', 'one'], viewport: { x: 0, y: 0, w: 4, h: 4 }, inputs: {}, outputs: { fragColor: 'outputTex' } },
      ],
      outputTex: 'outputTex',
    }),
    // Same blend/viewport contract on an MRT pass, rendered once per attachment so both
    // attachments' blend bounds are observable.
    new EffectDefinition({
      id: 'test/mrtBlendViewportFirst', namespace: 'test', func: 'mrtBlendViewportFirst', kind: 'generator', starter: true, params: {},
      textures: {
        outputTex: { width: 'screen', height: 'screen', format: 'rgba16f' },
        texB: { width: 'screen', height: 'screen', format: 'rgba16f' },
      },
      passes: [
        { name: 'seed', program: 'mrtSeed', drawBuffers: 2, inputs: {}, outputs: { out0: 'outputTex', out1: 'texB' } },
        { name: 'draw', program: 'mrtDraw', drawBuffers: 2, blend: ['one', 'one'], viewport: { x: 0, y: 0, w: 4, h: 4 }, inputs: {}, outputs: { out0: 'outputTex', out1: 'texB' } },
      ],
      outputTex: 'outputTex',
    }),
    new EffectDefinition({
      id: 'test/mrtBlendViewportSecond', namespace: 'test', func: 'mrtBlendViewportSecond', kind: 'generator', starter: true, params: {},
      textures: {
        texA: { width: 'screen', height: 'screen', format: 'rgba16f' },
        outputTex: { width: 'screen', height: 'screen', format: 'rgba16f' },
      },
      passes: [
        { name: 'seed', program: 'mrtSeed', drawBuffers: 2, inputs: {}, outputs: { out0: 'texA', out1: 'outputTex' } },
        { name: 'draw', program: 'mrtDraw', drawBuffers: 2, blend: ['one', 'one'], viewport: { x: 0, y: 0, w: 4, h: 4 }, inputs: {}, outputs: { out0: 'texA', out1: 'outputTex' } },
      ],
      outputTex: 'outputTex',
    }),
    // Iterated group whose second iteration patches `global_accum` inside a viewport box; the
    // outside texels must come from the group's stored copy of the attachment, not a zeroed
    // per-step scratch surface.
    new EffectDefinition({
      id: 'test/groupAccumViewport', namespace: 'test', func: 'groupAccumViewport', kind: 'generator', starter: true, iterated: true,
      params: { iterationCount: { type: 'int', default: 2 } },
      textures: { global_accum: { width: 'screen', height: 'screen', format: 'rgba16f' } },
      passes: [
        { name: 'seed', program: 'red', conditions: { runIf: [{ uniform: 'frame', equals: 0 }] }, inputs: {}, outputs: { fragColor: 'global_accum' } },
        { name: 'patch', program: 'green', conditions: { runIf: [{ uniform: 'frame', equals: 1 }] }, viewport: { x: 0, y: 0, w: 4, h: 4 }, inputs: {}, outputs: { fragColor: 'global_accum' } },
      ],
      outputTex: 'global_accum',
    }),
  ]
  return new CpuRenderer({
    registry: new EffectRegistry(definitions),
    kernelFactories: new Map([
      ['synth/fill:fill', fillFactory],
      ['filter/multi:add', addFactory],
      ['filter/multi:composite', compositeFactory],
      ['synth/external:external', externalFactory],
      ['synth/externalFilter:externalFilter', externalFilterFactory],
      ['filter/optional:optional', surfaceFallbackFactory],
      ['filter/repeatUniform:add', addFactory],
      ['filter/conditional:fill', fillFactory],
      ['filter/mrt:mrt', mrtFactory],
      ['filter/mrt:combine', combineFactory],
      ['filter/mrtMismatch:mrt', mrtFactory],
      ['filter/sizedScratch:writeResolution', writeResolutionFactory],
      ['filter/sizedScratch:probe', probeFactory],
      ['filter/highPrecision:writeTiny', writeTinyFactory],
      ['filter/highPrecision:copy', copyFactory],
      ['filter/viewportScale:writeResolution', writeResolutionFactory],
      ['filter/viewportScale:copy', copyFactory],
      ['filter/viewportBox:fill', fillFactory],
      ['filter/viewportNullOrigin:fill', fillFactory],
      ['filter/viewportOverhang:fill', fillFactory],
      ['filter/viewportUnderhang:fill', fillFactory],
      ['filter/viewportOutside:fill', fillFactory],
      ['test/blendClear:red', constantFactory(1, 0)],
      ['test/blendClear:green', constantFactory(0, 1)],
      ['test/blendViewport:halfRed', constantFactory(0.5, 0)],
      ['test/blendViewport:halfGreen', constantFactory(0, 0.5)],
      ['test/mrtBlendViewportFirst:mrtSeed', chunkFactory([0.25, 0, 0, 1], [0.5, 0, 0, 1])],
      ['test/mrtBlendViewportFirst:mrtDraw', chunkFactory([0, 0.25, 0, 1], [0, 0.5, 0, 1])],
      ['test/mrtBlendViewportSecond:mrtSeed', chunkFactory([0.25, 0, 0, 1], [0.5, 0, 0, 1])],
      ['test/mrtBlendViewportSecond:mrtDraw', chunkFactory([0, 0.25, 0, 1], [0, 0.5, 0, 1])],
      ['test/groupAccumViewport:red', constantFactory(1, 0)],
      ['test/groupAccumViewport:green', constantFactory(0, 1)],
    ]),
    tileRows: 2,
  })
}

test('canonical graphs route named textures, preserve original input, size and quantize intermediates, and repeat passes', () => {
  const result = fixture().render('search synth, filter\nfill().multi().write(o0)\nrender(o0)', { width: 4, height: 4 })

  assert.equal(result.surface.data[0], 0.49951171875)
  assert.equal(result.stats.passes, 5)
  assert.equal(result.stats.pixels, 16 + 4 + 4 + 4 + 16)
})

test('optional canonical surfaces bind transparent fallback textures and activity uniforms', () => {
  const program = 'search synth, filter\nfill(value: 0.25).optional().write(o0)\nrender(o0)'
  const result = fixture().render(program, { width: 1, height: 1 })
  assert.equal(result.surface.data[0], 0.25)
})

test('canonical graphs bind caller-provided external surfaces by declared texture name', async () => {
  const { Surface } = await import('../src/runtime/surface.js')
  const image = new Surface(1, 1, new Float32Array([0.25, 0.5, 0.75, 1]))
  const program = 'search synth\nexternal().write(o0)\nrender(o0)'
  const result = fixture().render(program, { width: 1, height: 1, externalTextures: { imageTex: image } })

  assert.deepEqual([...result.surface.data], [0.25, 0.5, 0.75, 1])
  assert.throws(() => fixture().render(program, { width: 1, height: 1 }), /requires external texture "imageTex"/)
})

test('canonical external textures use linear filtering', async () => {
  const { Surface } = await import('../src/runtime/surface.js')
  const image = new Surface(2, 2, new Float32Array([
    1, 0, 0, 1, 0, 1, 0, 1,
    0, 0, 1, 1, 1, 1, 1, 1,
  ]))
  const result = fixture().render('search synth\nexternalFilter().write(o0)\nrender(o0)', {
    width: 1,
    height: 1,
    externalTextures: { imageTex: image },
  })
  assert.deepEqual([...result.surface.data], [0.5, 0.5, 0.5, 1])
})

test('string-valued pass.repeat resolves from uniforms', async () => {
  const defaultProgram = 'search synth, filter\nfill(value: 0).repeatUniform().write(o0)\nrender(o0)'
  const defaultResult = fixture().render(defaultProgram, { width: 1, height: 1 })
  assert.equal(defaultResult.surface.data[0], 0.375) // 3 (default iterations) * 0.125

  const overrideProgram = 'search synth, filter\nfill(value: 0).repeatUniform(iterations: 5).write(o0)\nrender(o0)'
  const overrideResult = fixture().render(overrideProgram, { width: 1, height: 1 })
  assert.equal(overrideResult.surface.data[0], 0.625) // 5 * 0.125

  // Async twin must mirror the sync path byte-for-byte.
  const asyncResult = await fixture().renderAsync(overrideProgram, { width: 1, height: 1 })
  assert.deepEqual([...asyncResult.surface.data], [...overrideResult.surface.data])
})

test('conditional passes honor runIf equals', () => {
  const modeA = fixture().render('search filter\nconditional(mode: 0).write(o0)\nrender(o0)', { width: 1, height: 1 })
  const modeB = fixture().render('search filter\nconditional(mode: 1).write(o0)\nrender(o0)', { width: 1, height: 1 })

  assert.equal(modeA.surface.data[0], 0.25)
  assert.equal(modeA.stats.passes, 1) // proves branchB was skipped, not merely overwritten
  assert.equal(modeB.surface.data[0], 0.75)
  assert.equal(modeB.stats.passes, 1)
})

test('drawBuffers pass writes every named destination', async () => {
  const program = 'search filter\nmrt().write(o0)\nrender(o0)'
  const result = fixture().render(program, { width: 1, height: 1 })
  assert.deepEqual([...result.surface.data], [0.125, 0.25, 0.625, 0.75])

  const asyncResult = await fixture().renderAsync(program, { width: 1, height: 1 })
  assert.deepEqual([...asyncResult.surface.data], [...result.surface.data])
})

test('MRT destinations with mismatched resolved sizes throw instead of scrambling pixels', async () => {
  // _texA resolves to 4x4 (width:'input' against a 4x4 render); _texB is fixed at 2x2 —
  // a real-world analog of points/life's undeclared (screen-size) agent textures next to
  // its fixed-size global_life_data. Must fail loudly, not silently corrupt the smaller one.
  const program = 'search filter\nmrtMismatch().write(o0)\nrender(o0)'
  const expectedMessage = /filter\/mrtMismatch.*"split".*_texA \(4x4\).*_texB \(2x2\)/s

  assert.throws(() => fixture().render(program, { width: 4, height: 4 }), expectedMessage)
  await assert.rejects(() => fixture().renderAsync(program, { width: 4, height: 4 }), expectedMessage)
})

test('param and screenDivide texture sizes resolve', () => {
  const result = fixture().render('search filter\nsizedScratch().write(o0)\nrender(o0)', { width: 64, height: 64 })
  assert.equal(result.surface.data[0], 16) // _grid: ceil(64 / zoom-default 4)
  assert.equal(result.surface.data[1], 8) // _agents: stateSize default 8
})

test('rgba32f textures are not quantized', () => {
  const result = fixture().render('search filter\nhighPrecision().write(o0)\nrender(o0)', { width: 1, height: 1 })
  assert.equal(result.surface.data[0], Math.fround(0.00001))
})

test('viewport w/h and scale dimension specifications resolve correctly', () => {
  const result = fixture().render('search filter\nviewportScale().write(o0)\nrender(o0)', { width: 64, height: 64 })
  const at = (surface, x, y) => {
    const base = (y * surface.width + x) * 4
    return [...surface.data.slice(base, base + 4)]
  }
  // Box { w: 32, h: 16 } covers presented rows 48..63, columns 0..31.
  assert.deepEqual(at(result.surface, 0, 63), [64, 64, 0, 1])
  assert.deepEqual(at(result.surface, 31, 48), [64, 64, 0, 1])
  assert.deepEqual(at(result.surface, 32, 63), [0, 0, 0, 0])
  assert.deepEqual(at(result.surface, 0, 47), [0, 0, 0, 0])

  // Test min clamping: width 8 -> 8 * 0.5 = 4, clamped up to min: 8
  const clampedMin = fixture().render('search filter\nviewportScale().write(o0)\nrender(o0)', { width: 8, height: 8 })
  assert.deepEqual(at(clampedMin.surface, 0, 7), [8, 8, 0, 1])
  assert.deepEqual(at(clampedMin.surface, 0, 5), [0, 0, 0, 0])

  // Test max clamping: width 512 -> 512 * 0.5 = 256, clamped down to max: 128
  const clampedMax = fixture().render('search filter\nviewportScale().write(o0)\nrender(o0)', { width: 512, height: 512 })
  assert.deepEqual(at(clampedMax.surface, 0, 511), [512, 512, 0, 1])
  assert.deepEqual(at(clampedMax.surface, 128, 511), [0, 0, 0, 0])
})

test('a viewport-boxed pass renders the full frame and keeps the base content outside the box', () => {
  const result = fixture().render('search filter\nviewportBox().write(o0)\nrender(o0)', { width: 64, height: 64 })
  assert.equal(result.surface.width, 64)
  assert.equal(result.surface.height, 64)
  const at = (x, y) => {
    const base = (y * 64 + x) * 4
    return [...result.surface.data.slice(base, base + 4)]
  }
  // Bottom-of-presented-image convention: authored y=0 addresses the bottom row,
  // so the box { x: 0, y: 0, w: 32, h: 32 } covers presented rows 32..63.
  assert.deepEqual(at(0, 63), [1, 0, 0, 1])
  assert.deepEqual(at(31, 32), [1, 0, 0, 1])
  assert.deepEqual(at(0, 0), [0, 0, 0, 1])
  assert.deepEqual(at(31, 31), [0, 0, 0, 1])
  assert.deepEqual(at(63, 63), [0, 0, 0, 1])
})

test('a null viewport origin resolves to 0,0', () => {
  const result = fixture().render('search filter\nviewportNullOrigin().write(o0)\nrender(o0)', { width: 64, height: 64 })
  const at = (x, y) => {
    const base = (y * 64 + x) * 4
    return [...result.surface.data.slice(base, base + 4)]
  }
  // Box { x: 0, y: 0, w: 16, h: 16 } covers presented rows 48..63, columns 0..15.
  assert.deepEqual(at(0, 63), [1, 0, 0, 1])
  assert.deepEqual(at(15, 48), [1, 0, 0, 1])
  assert.deepEqual(at(16, 63), [0, 0, 0, 1])
  assert.deepEqual(at(0, 47), [0, 0, 0, 1])
  assert.deepEqual(at(0, 0), [0, 0, 0, 1])
})

test('viewportSpan clamps both origins to the attachment and never returns a negative start', () => {
  // Every clipping edge of the shared viewport resolver: the renderer reaches the
  // same texels through `viewportSpan`, so a span that starts left of zero or runs
  // past the attachment would walk outside the surface's pixel buffer.
  const span = (viewport) => viewportSpan(viewport, 8, 8)

  // A box that starts left of the attachment clamps its start to column 0 and keeps
  // the whole visible width, rather than starting at a negative column.
  assert.deepEqual(span({ x: -6, y: 0, w: 16, h: 4 }), { colStart: 0, colEnd: 8, rowStart: 4, rowEnd: 8 })
  // A box reaching past the right edge clamps its end to the attachment width.
  assert.deepEqual(span({ x: 6, y: 0, w: 16, h: 4 }), { colStart: 6, colEnd: 8, rowStart: 4, rowEnd: 8 })
  // A box entirely left of or past the attachment collapses instead of running backwards.
  for (const viewport of [{ x: -20, y: 0, w: 16, h: 4 }, { x: 100, y: 0, w: 16, h: 4 }]) {
    const resolved = span(viewport)
    assert.ok(resolved.colStart >= 0, `colStart ${resolved.colStart} is not negative`)
    assert.ok(resolved.colEnd <= 8, `colEnd ${resolved.colEnd} stays inside the attachment`)
  }
  // The vertical edges clamp the same way, measured from the top of the surface.
  assert.deepEqual(span({ x: 0, y: -6, w: 4, h: 16 }), { colStart: 0, colEnd: 4, rowStart: 0, rowEnd: 8 })
  assert.deepEqual(span({ x: 0, y: 6, w: 4, h: 16 }), { colStart: 0, colEnd: 4, rowStart: 0, rowEnd: 2 })

  // A zero-area box covers nothing: rounding must not grow an empty rectangle into a texel.
  for (const viewport of [{ x: 0, y: 0, w: 0, h: 4 }, { x: 0, y: 0, w: 4, h: 0 }]) {
    assert.deepEqual(span(viewport), { colStart: 0, colEnd: 0, rowStart: 0, rowEnd: 0 })
  }
  // Origins round down and reaches round up, so a fractional box covers every texel it touches.
  assert.deepEqual(span({ x: 1.5, y: 0, w: 2.25, h: 4 }), { colStart: 1, colEnd: 4, rowStart: 4, rowEnd: 8 })
  // A non-finite edge covers nothing rather than propagating NaN into the pixel loop.
  for (const edge of ['x', 'y', 'w', 'h']) {
    const viewport = { x: 0, y: 0, w: 4, h: 4 }
    viewport[edge] = Number.NaN
    assert.deepEqual(span(viewport), { colStart: 0, colEnd: 0, rowStart: 0, rowEnd: 0 }, `NaN ${edge}`)
  }
})

test('a viewport fully outside the attachment rasterizes zero texels and reports zero pixels', async () => {
  const program = 'search filter\nviewportOutside().write(o0)\nrender(o0)'
  for (const result of [
    fixture().render(program, { width: 64, height: 64 }),
    await fixture().renderAsync(program, { width: 64, height: 64 }),
  ]) {
    // Only the 64x64 base fill contributes coverage; the clamped box is empty.
    assert.equal(result.stats.passes, 2)
    assert.equal(result.stats.pixels, 64 * 64)
    for (const [x, y] of [[0, 0], [63, 0], [0, 63], [63, 63], [32, 32]]) {
      assert.deepEqual(pixelAt(result.surface, x, y), [0, 0, 0, 1])
    }
  }
})

test('a viewport overhanging the attachment edge clamps to the edge and paints nothing outside', async () => {
  const program = 'search filter\nviewportOverhang().write(o0)\nrender(o0)'
  for (const result of [
    fixture().render(program, { width: 8, height: 8 }),
    await fixture().renderAsync(program, { width: 8, height: 8 }),
  ]) {
    // Box { x: 6, y: 0, w: 16, h: 4 } reaches column 22 but the frame is 8 wide, so the
    // clamped span is columns 6..7 over presented rows 4..7 — 2 * 4 = 8 texels.
    assert.equal(result.stats.passes, 2)
    assert.equal(result.stats.pixels, 64 + 8)
    assert.deepEqual(pixelAt(result.surface, 6, 7), [1, 0, 0, 1])
    assert.deepEqual(pixelAt(result.surface, 7, 4), [1, 0, 0, 1])
    // The overhang must not wrap around to the left edge or grow a row.
    assert.deepEqual(pixelAt(result.surface, 0, 7), [0, 0, 0, 1])
    assert.deepEqual(pixelAt(result.surface, 5, 7), [0, 0, 0, 1])
    assert.deepEqual(pixelAt(result.surface, 7, 3), [0, 0, 0, 1])
  }
})

test('a viewport running off the left edge clamps to column 0 and still paints its visible span', async () => {
  const program = 'search filter\nviewportUnderhang().write(o0)\nrender(o0)'
  for (const result of [
    fixture().render(program, { width: 8, height: 8 }),
    await fixture().renderAsync(program, { width: 8, height: 8 }),
  ]) {
    // Box { x: -6, y: 0, w: 16, h: 4 } starts six columns left of the frame; the
    // visible span is columns 0..7 over presented rows 4..7 — 8 * 4 = 32 texels.
    assert.equal(result.stats.passes, 2)
    assert.equal(result.stats.pixels, 64 + 32)
    assert.deepEqual(pixelAt(result.surface, 0, 7), [1, 0, 0, 1])
    assert.deepEqual(pixelAt(result.surface, 7, 4), [1, 0, 0, 1])
    // Rows outside the box must keep the base fill.
    assert.deepEqual(pixelAt(result.surface, 0, 3), [0, 0, 0, 1])
    assert.deepEqual(pixelAt(result.surface, 7, 3), [0, 0, 0, 1])
  }
})

test('a clearing additive pass blends against transparent black on sync and async renders', async () => {
  const program = 'search test\nblendClear().write(o0)\nrender(o0)'
  for (const result of [
    fixture().render(program, { width: 8, height: 8 }),
    await fixture().renderAsync(program, { width: 8, height: 8 }),
  ]) {
    // The seed pass wrote [1, 0, 0, 1]; the clearing additive pass replaces it with [0, 1, 0, 1].
    assert.deepEqual(pixelAt(result.surface, 0, 0), [0, 1, 0, 1])
    assert.deepEqual(pixelAt(result.surface, 7, 7), [0, 1, 0, 1])
  }
})

test('an additive viewport pass blends inside the box and leaves outside texels untouched', async () => {
  const program = 'search test\nblendViewport().write(o0)\nrender(o0)'
  for (const result of [
    fixture().render(program, { width: 8, height: 8 }),
    await fixture().renderAsync(program, { width: 8, height: 8 }),
  ]) {
    // Box { x: 0, y: 0, w: 4, h: 4 } covers presented rows 4..7, columns 0..3.
    assert.deepEqual(pixelAt(result.surface, 1, 7), [0.5, 0.5, 0, 2])
    assert.deepEqual(pixelAt(result.surface, 3, 4), [0.5, 0.5, 0, 2])
    // Outside the box the seed value survives; it is not blended with itself a second time.
    assert.deepEqual(pixelAt(result.surface, 6, 0), [0.5, 0, 0, 1])
    assert.deepEqual(pixelAt(result.surface, 1, 3), [0.5, 0, 0, 1])
    assert.deepEqual(pixelAt(result.surface, 4, 7), [0.5, 0, 0, 1])
  }
})

test('an additive viewport pass blends inside the box on every MRT attachment', async () => {
  const first = 'search test\nmrtBlendViewportFirst().write(o0)\nrender(o0)'
  const second = 'search test\nmrtBlendViewportSecond().write(o0)\nrender(o0)'
  for (const result of [
    fixture().render(first, { width: 8, height: 8 }),
    await fixture().renderAsync(first, { width: 8, height: 8 }),
  ]) {
    assert.deepEqual(pixelAt(result.surface, 1, 7), [0.25, 0.25, 0, 2])
    assert.deepEqual(pixelAt(result.surface, 6, 0), [0.25, 0, 0, 1])
  }
  for (const result of [
    fixture().render(second, { width: 8, height: 8 }),
    await fixture().renderAsync(second, { width: 8, height: 8 }),
  ]) {
    assert.deepEqual(pixelAt(result.surface, 1, 7), [0.5, 0.5, 0, 2])
    assert.deepEqual(pixelAt(result.surface, 6, 0), [0.5, 0, 0, 1])
  }
})

test('an iterated-group viewport pass restores global_accum outside the box from group state', async () => {
  const program = 'search test\ngroupAccumViewport().write(o0)\nrender(o0)'
  for (const result of [
    fixture().render(program, { width: 8, height: 8 }),
    await fixture().renderAsync(program, { width: 8, height: 8 }),
  ]) {
    // Iteration 0 paints red into global_accum; iteration 1 patches green inside the box.
    assert.deepEqual(pixelAt(result.surface, 1, 7), [0, 1, 0, 1])
    assert.deepEqual(pixelAt(result.surface, 6, 0), [1, 0, 0, 1])
    assert.deepEqual(pixelAt(result.surface, 1, 3), [1, 0, 0, 1])
    assert.deepEqual(pixelAt(result.surface, 4, 7), [1, 0, 0, 1])
  }
})
