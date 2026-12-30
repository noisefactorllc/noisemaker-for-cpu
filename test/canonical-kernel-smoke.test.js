import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import { canonicalAdapterFactories, canonicalKernelFactories, createDefaultRegistry, effectCatalog, kernelFactories, kernels } from '../src/effects/catalog.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { bindCanonicalKernel, createCanonicalBindings } from '../src/csl/glsl-kernel.js'
import { runPass } from '../src/runtime/pass-runner.js'
import { Surface } from '../src/runtime/surface.js'

function patternedSurface(width, height) {
  const data = new Float32Array(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4
      data[index] = (((31 * x + 17 * y + 7) % 97) + 1) / 101
      data[index + 1] = (((13 * x + 37 * y + 11) % 89) + 2) / 97
      data[index + 2] = (((43 * x + 5 * y + 3) % 83) + 3) / 91
      data[index + 3] = 1
    }
  }
  return new Surface(width, height, data)
}

function renderMedianFactory(factory, input) {
  const kernel = bindCanonicalKernel(factory, {
    width: input.width,
    height: input.height,
    uniforms: { RADIUS: 3, threshold: 0 },
    textures: { inputTex: input },
  })
  const destination = new Surface(input.width, input.height)
  runPass({ kernel, destination })
  return destination
}

test('billboard depth merge preserves integer run boundaries and stable depth ordering', () => {
  const factory = canonicalKernelFactories['render/pointsBillboardRender:depthMerge']
  const cases = [
    { keys: [3, 1, 4, 2], stages: [
      [[1, 1], [3, 0], [2, 3], [4, 2]],
      [[1, 1], [2, 3], [3, 0], [4, 2]],
    ] },
    { keys: [3, 1, 3, 1], stages: [
      [[1, 1], [3, 0], [1, 3], [3, 2]],
      [[1, 1], [1, 3], [3, 0], [3, 2]],
    ] },
    { keys: [5, 1, 4, 2, 3], stages: [
      [[1, 1], [5, 0], [2, 3], [4, 2], [3, 4]],
      [[1, 1], [2, 3], [4, 2], [5, 0], [3, 4]],
      [[1, 1], [2, 3], [3, 4], [4, 2], [5, 0]],
    ] },
  ]

  for (const { keys, stages } of cases) {
    let records = keys.map((key, index) => [key, index])
    for (const [stage, expected] of stages.entries()) {
      const width = records.length
      const orderTex = new Surface(width, 1)
      records.forEach(([key, index], position) => {
        orderTex.data.set([key, index, 0, 1], position * 4)
      })
      const kernel = bindCanonicalKernel(factory, {
        width, height: 1,
        uniforms: { runLength: 2 ** stage },
        textures: { orderTex },
      })
      const actual = []
      for (let x = 0; x < width; x += 1) {
        const out = new Float32Array(4)
        kernel({
          fragCoord: new Float32Array([x + 0.5, 0.5]),
          uv: new Float32Array([(x + 0.5) / width, 0.5]),
          resolution: new Float32Array([width, 1]),
        }, out)
        actual.push([out[0], out[1]])
      }
      assert.deepEqual(actual, expected, `depth merge width ${width}, run length ${2 ** stage}`)
      records = actual
    }
  }
})

test('billboard depth merge orders across surface rows and partial final blocks', () => {
  const factory = canonicalKernelFactories['render/pointsBillboardRender:depthMerge']
  const cases = [
    { width: 3, height: 2, records: [[5, 0], [1, 1], [4, 2], [3, 3], [2, 4], [6, 5]] },
    { width: 5, height: 1, records: [[4, 0], [4, 1], [1, 2], [9, 3], [1, 4]] },
    { width: 5, height: 3, records: [[7, 0], [2, 1], [9, 2], [1, 3], [5, 4], [3, 5], [8, 6], [2, 7],
      [1, 8], [6, 9], [4, 10], [9, 11], [7, 12], [2, 13], [5, 14]] },
  ]

  for (const { width, height, records: initial } of cases) {
    let records = initial
    for (let stage = 0; 2 ** stage < initial.length; stage += 1) {
      const orderTex = new Surface(width, height)
      // Records run in shader order, so row 0 of the texture is the last surface row.
      records.forEach(([key, index], position) => {
        const row = height - 1 - Math.floor(position / width)
        orderTex.data.set([key, index, 0, 1], ((row * width) + (position % width)) * 4)
      })
      const destination = new Surface(width, height)
      runPass({
        kernel: bindCanonicalKernel(factory, {
          width, height,
          uniforms: { runLength: 2 ** stage },
          textures: { orderTex },
        }),
        destination,
      })
      const actual = records.map((_, position) => {
        const row = height - 1 - Math.floor(position / width)
        const offset = ((row * width) + (position % width)) * 4
        return [destination.data[offset], destination.data[offset + 1]]
      })
      // One merge stage sorts each 2 * runLength window; the inputs are already sorted runs.
      const expected = []
      for (let start = 0; start < records.length; start += 2 * (2 ** stage)) {
        expected.push(...records.slice(start, start + (2 * (2 ** stage)))
          .sort((a, b) => (a[0] - b[0]) || (a[1] - b[1])))
      }
      assert.deepEqual(actual, expected, `depth merge ${width}x${height}, run length ${2 ** stage}`)
      records = actual
    }
    const sorted = [...initial].sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]))
    assert.deepEqual(records, sorted, `depth merge ${width}x${height} fully orders ${initial.length} records`)
  }
})

test('billboard alpha blend converts premultiplied trail RGB to straight RGB', () => {
  const factory = canonicalKernelFactories['render/pointsBillboardRender:blend']
  const inputTex = new Surface(1, 1, new Float32Array([0, 0, 0, 0]))
  const trailTex = new Surface(1, 1, new Float32Array([0.1666259765625, 0.2666015625, 0.39990234375, 0.5]))
  const destination = new Surface(1, 1)
  const kernel = bindCanonicalKernel(factory, {
    width: 1, height: 1,
    uniforms: { inputIntensity: 0, blendMode: 1 },
    textures: { inputTex, trailTex },
  })
  runPass({ kernel, destination })
  assert.deepEqual(Array.from(destination.data), [0.333251953125, 0.533203125, 0.7998046875, 0.5])
})

test('classic palette parameters expand to canonical shader uniforms', () => {
  const registry = createDefaultRegistry()
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const definition = compileDsl('search classicNoisedeck\nshaders 1\nnoise().write(o0)', registry).chains[0].steps[0].definition
  const params = definition.normalizeArguments([])
  const { uniforms } = renderer.buildBindings(
    definition,
    params,
    [],
    null,
    new Map(),
    { width: 1, height: 1, time: 0, seed: 1, externalTextures: {} },
  )

  assert.deepEqual(uniforms.paletteAmp, [0.56851584, 0.7740668, 0.23485267])
  assert.deepEqual(uniforms.paletteFreq, [1, 1, 1])
  assert.deepEqual(uniforms.paletteOffset, [0.5, 0.5, 0.5])
  assert.deepEqual(uniforms.palettePhase, [0.727029, 0.08039695, 0.10427457])
  assert.equal(uniforms.paletteMode, 3)
})

test('generated canonical noise kernel executes with pooled vector type operations', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render('search synth\nnoise().write(o0)\nrender(o0)', { width: 2, height: 2, seed: 3, time: 0.25 })
  assert.ok(result.surface.data.every(Number.isFinite))
})

test('testPattern numbered glyph matches the M4 Metal authority at 64x64', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render(
    'search synth\ntestPattern().write(o0)\nrender(o0)',
    { width: 64, height: 64, seed: 1, time: 0.25, oneShot: 'initial' },
  )
  const hash = createHash('sha256').update(result.toRgba8()).digest('hex')
  assert.equal(hash, '4bdd1636dd6bccdb3e16c3b57a19bd55dbf867887b72f8d628fa0e57b0f8932d')
})

test('flow3d one-iteration output retains the recorded M4 Metal first-frame capture', () => {
  // Pinned authority a1a3fa2a84223dfc1f5ec2c7a54a6f4269139c15;
  // capture evidence: https://github.com/noisefactorllc/noisemaker-for-cpu/issues/2#issuecomment-6152344030
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const blank = new Surface(8, 8)
  blank.format = 'rgba16f'
  const result = renderer.render(
    'search synth3d, filter3d, render\nnoise3d(seed: 0, volumeSize: x32).flow3d(iterationCount: 1).render3d().write(o0)\nrender(o0)',
    { width: 8, height: 8, seed: 1, time: 0.25, oneShot: 'initial', externalTextures: { imageTex: blank, textTex: blank } },
  )
  const hash = createHash('sha256').update(result.toRgba8()).digest('hex')
  assert.equal(hash, '4feb5a3d4f3eda830e094da91bf3e009aef28d419ad8028ac02af38e1a918bf0')
})

test('flow3d two-iteration output follows the animated noise3d authority input', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const blank = new Surface(8, 8)
  blank.format = 'rgba16f'
  const result = renderer.render(
    'search synth3d, filter3d, render\nnoise3d(seed: 0, volumeSize: x32).flow3d(iterationCount: 2).render3d().write(o0)\nrender(o0)',
    { width: 8, height: 8, seed: 1, time: 0.15333333333333332, oneShot: 'initial', externalTextures: { imageTex: blank, textTex: blank } },
  )
  const hash = createHash('sha256').update(result.toRgba8()).digest('hex')
  assert.equal(hash, '0165ffddf3120854c80c0e36e8446253a00733b776ff45a5ecd004bd408e5fb1')
})

test('canonical bindings contain no reactive-only inputs', () => {
  const bindings = createCanonicalBindings({ width: 1, height: 1 })
  assert.equal(Object.hasOwn(bindings, 'audioWaveform'), false)
  assert.equal(Object.hasOwn(bindings, 'audioSpectrum'), false)
  assert.equal(Object.hasOwn(bindings, 'midiClockCount'), false)
})

test('classic simplex ternary assigns both lattice branches', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render(
    'search classicNoisedeck\nshaders 1\nnoise(type: simplex, xScale: 8, yScale: 8, seed: 3, octaves: 1, speed: 0, refractAmt: 0, kaleido: 1, colorMode: mono).write(o0)\nrender(o0)',
    { width: 16, height: 16, time: 0.25, seed: 1 },
  )
  const bytes = result.toRgba8()
  assert.deepEqual([...bytes.slice(0, 8)], [105, 105, 105, 255, 138, 138, 138, 255])
  assert.deepEqual([...bytes.slice((8 * 16 + 8) * 4, (8 * 16 + 8) * 4 + 4)], [207, 207, 207, 255])
  assert.deepEqual([...bytes.slice((5 * 16 + 15) * 4, (5 * 16 + 15) * 4 + 4)], [236, 236, 236, 255])
})

test('polygon vector rotation preserves simultaneous GLSL assignment semantics', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render('search synth\npolygon().write(o0)\nrender(o0)', { width: 8, height: 8, time: 0.25 })
  const bytes = result.toRgba8()
  assert.deepEqual([...bytes.slice((3 * 8 + 2) * 4, (3 * 8 + 6) * 4)], [
    0, 0, 0, 255,
    255, 255, 255, 255,
    255, 255, 255, 255,
    0, 0, 0, 255,
  ])
})

test('zero-smoothing polygon preserves the reference hard-edge alpha mask', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render(
    'search synth\npolygon(smooth: 0, bgAlpha: 0).write(o0)\nrender(o0)',
    { width: 8, height: 8, time: 0.25 },
  )
  const bytes = result.toRgba8()
  assert.deepEqual([...bytes.slice(0, 4)], [0, 0, 0, 0])
  assert.deepEqual([...bytes.slice((3 * 8 + 3) * 4, (3 * 8 + 3) * 4 + 4)], [255, 255, 255, 255])
})

test('cell split compares vector cell IDs component-by-component', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render(
    'search synth, mixer\nnoise().cellSplit(invert: sourceB).write(o0)\nrender(o0)',
    { width: 8, height: 8, time: 0.25 },
  )
  const bytes = result.toRgba8()
  assert.deepEqual([...bytes.slice(0, 8)], [36, 166, 37, 255, 0, 0, 0, 255])
})

test('integer casts retain GLSL precedence inside normal-map coordinates', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render(
    'search synth, filter\nnoise(seed: 1, ridges: true).normalMap().write(o0)\nrender(o0)',
    { width: 8, height: 8, time: 0.25 },
  )
  assert.deepEqual([...result.toRgba8().slice(0, 4)], [204, 183, 213, 255])
})

test('Newton POI low-coordinate swizzle preserves all four center components', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render('search synth\nnewton().write(o0)\nrender(o0)', { width: 8, height: 8, time: 0.25 })
  assert.deepEqual([...result.toRgba8().slice(0, 8)], [87, 87, 87, 255, 86, 86, 86, 255])
})

test('scalar swizzles on texture calls retain their selected component', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render(
    'search synth, filter\nnoise(seed: 1, ridges: true).pixelSort().write(o0)\nrender(o0)',
    { width: 8, height: 8, time: 0.25 },
  )
  assert.deepEqual([...result.toRgba8().slice(0, 8)], [225, 232, 127, 255, 42, 218, 177, 255])
})

test('dynamic Bayer matrix indexing preserves the canonical dither threshold', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render(
    'search synth, filter\nnoise(seed: 1, ridges: true).dither().write(o0)\nrender(o0)',
    { width: 8, height: 8, time: 0.25 },
  )
  assert.deepEqual([...result.toRgba8().slice(0, 8)], [170, 255, 170, 255, 85, 255, 255, 255])
})

test('error-diffusion dither matches the pinned WebGL2 frame', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render(
    'search synth, filter\nnoise(seed: 1, ridges: true).dither(type: errorDiffusion).write(o0)\nrender(o0)',
    { width: 8, height: 8, time: 0.25, oneShot: 'initial' },
  )
  const hash = createHash('sha256').update(result.toRgba8()).digest('hex')
  assert.equal(hash, '800dd44f9f0fff87585ff05e1b54d9bbf4fd2855ebdb08b571b46a8e15f9fe02')
})

test('generated canonical median kernel binds scalar conversion callbacks', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render('search synth, filter\nsolid(color: #369).median().write(o0)\nrender(o0)', { width: 2, height: 2 })
  assert.ok(result.surface.data.every(Number.isFinite))
})

test('generated median factory preserves vector value semantics for patterned inputs', () => {
  const generatedFactory = canonicalKernelFactories['filter/median:median']
  const adapterFactory = canonicalAdapterFactories['filter/median:median']

  for (const size of [4, 5, 6]) {
    const generated = renderMedianFactory(generatedFactory, patternedSurface(size, size))
    const adapter = renderMedianFactory(adapterFactory, patternedSurface(size, size))
    assert.deepEqual(
      new Uint32Array(generated.data.buffer, generated.data.byteOffset, generated.data.length),
      new Uint32Array(adapter.data.buffer, adapter.data.byteOffset, adapter.data.length),
      `${size}x${size} generated median output must match the routed adapter bit-for-bit`,
    )
  }
})

test('generated median factory preserves negative packed channels', () => {
  const input = new Surface(3, 3)
  input.clear([-0.5, 0.25, 0.5, 1])
  const generated = renderMedianFactory(canonicalKernelFactories['filter/median:median'], input)
  const adapter = renderMedianFactory(canonicalAdapterFactories['filter/median:median'], input)

  assert.ok(generated.data.every(Number.isFinite), 'generated median output must remain finite')
  assert.deepEqual([...generated.data.slice(0, 4)], [-0.5, 0.25, 0.5, 1])
  assert.deepEqual(
    new Uint32Array(generated.data.buffer, generated.data.byteOffset, generated.data.length),
    new Uint32Array(adapter.data.buffer, adapter.data.byteOffset, adapter.data.length),
  )
})

test('median public route remains the optimized compatibility adapter', () => {
  assert.equal(
    kernelFactories.get('filter/median:median'),
    canonicalAdapterFactories['filter/median:median'],
  )
})

for (const [name, source, options] of [
  ['degauss', 'search synth, filter\nsolid(color: #369).degauss().write(o0)\nrender(o0)', {}],
  ['lens warp', 'search synth, filter\nsolid(color: #369).lensWarp().write(o0)\nrender(o0)', {}],
  ['outline', 'search synth, filter\nsolid(color: #369).outline().write(o0)\nrender(o0)', {}],
  ['curl', 'search synth\ncurl().write(o0)\nrender(o0)', {}],
  ['remap', 'search synth\nremap(bgColor: #369, bgAlpha: 0.75).write(o0)\nrender(o0)', {}],
]) {
  test(`generated canonical ${name} kernel emits finite default pixels`, () => {
    const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
    const result = renderer.render(source, { width: 2, height: 2, seed: 3, time: 0.25, ...options })
    assert.ok(result.surface.data.every(Number.isFinite))
  })
}

test('smooth blur preserves finite vector-weighted texel accumulation', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render(
    'search synth, filter\nmodPattern().smooth(type: blur, radius: 4).write(o0)\nrender(o0)',
    { width: 4, height: 4, time: 0.25 },
  )
  assert.ok(result.surface.data.every(Number.isFinite))
})

for (const [name, source] of [
  ['classic fractal', 'search classicNoisedeck\nfractal().write(o0)\nrender(o0)'],
  ['historic palette', 'search synth, filter\nsolid(color: #369).historicPalette().write(o0)\nrender(o0)'],
  ['cosine palette', 'search synth, filter\nsolid(color: #369).palette().write(o0)\nrender(o0)'],
  ['Julia', 'search synth\njulia(iterations: 50).write(o0)\nrender(o0)'],
]) {
  test(`canonical ${name} compatibility adapter emits finite pixels`, () => {
    if (name === 'classic fractal') {
      assert.equal(
        kernelFactories.get('classicNoisedeck/fractal:fractal'),
        canonicalAdapterFactories['classicNoisedeck/fractal:fractal'],
      )
    }
    const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
    const result = renderer.render(source, { width: 2, height: 2, seed: 3, time: 0.25 })
    assert.ok(result.surface.data.every(Number.isFinite))
  })
}

test('canonical remap routes odd and even packed polygon vertices', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const result = renderer.render(`search synth
solid(color: #f00).write(o0)
remap(zoneCount: 1, bgColor: #00f, zone0_tex: o0, zone0_count: 3,
  zone0_v0: [0, 0, 1, 0], zone0_v1: [0, 1, 0, 0]).write(o1)
render(o1)`, { width: 4, height: 4 })
  const red = []
  const blue = []
  for (let index = 0; index < result.surface.data.length; index += 4) {
    red.push(result.surface.data[index])
    blue.push(result.surface.data[index + 2])
  }
  assert.ok(red.some((value) => value > 0.5))
  assert.ok(blue.some((value) => value > 0.5))
})

test('pondRipples speed animates the ripple phase and defaults to the prior static behavior', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  // A solid-color input can't reveal a spatial warp (sampling any coordinate
  // of a flat color yields that same color), so use a time-frozen noise
  // field as the input; the only remaining time dependence is pondRipples's
  // own speed uniform.
  const source = (speed) => `search filter, synth
noise(seed: 1, scaleX: 12, scaleY: 12, wrap: false, speed: 0).write(o0)
read(o0).pondRipples(amount: 80, ridges: 6, speed: ${speed}).write(o1)
render(o1)`
  const render = (speed, time) => [...renderer.render(source(speed), {
    width: 16, height: 16, time, seed: 1, oneShot: 'initial',
  }).toRgba8()]

  const static0Early = render(0, 0.25)
  const static0Late = render(0, 0.75)
  const moving3Early = render(3, 0.25)
  const moving3Late = render(3, 0.75)

  assert.deepEqual(static0Early, static0Late, 'speed 0 must stay bit-identical across time (the pre-resync static behavior)')
  assert.notDeepEqual(moving3Early, moving3Late, 'nonzero speed must animate the ripple phase across time')
  assert.notDeepEqual(static0Early, moving3Early, 'nonzero speed must diverge from the static default at the same time')
})

test('median compatibility kernel preserves unsigned packed whole-color ordering', () => {
  const data = new Float32Array(3 * 3 * 4)
  for (let index = 0; index < data.length; index += 4) data.set([1, 0, 0, 1], index)
  data.set([0, 0, 1, 0.25], (1 * 3 + 1) * 4)
  const input = new Surface(3, 3, data)
  const kernel = bindCanonicalKernel(kernelFactories.get('filter/median:median'), {
    width: 3,
    height: 3,
    uniforms: { RADIUS: 1, threshold: 0 },
    textures: { inputTex: input },
  })
  const out = new Float32Array(4)
  kernel({ fragCoord: new Float32Array([1.5, 1.5]), uv: new Float32Array([0.5, 0.5]), resolution: new Float32Array([3, 3]) }, out)
  assert.deepEqual([...out], [1, 0, 0, 0.25])
})

// Each of the 21 stateful/particle effects has generated canonical kernels for its non-scatter
// passes (62 factories total, up from 57: reference 0ed489ec gave render/pointsBillboardRender
// five new non-scatter passes - clearDefocus, depthKeys, depthMerge, spriteMean, spriteMeanTiles
// - for its depth-sorted alpha blend and aperture defocus; the five vertex-stage scatter passes,
// including its viewMode-split deposit/deposit_alpha, still route through hand-written adapters
// instead - see scatter-registry.js). This test binds every one of those 62 factories directly
// and calls it over a minimal 2x2 context, independent of the renderer's iteration-group/
// pooling machinery - dedicated, per-factory coverage that catalog-smoke.test.js's end-to-end
// program-rendering sweep doesn't provide on its own. Keys are derived from
// canonicalKernelFactories rather than hand-listed so a drift between this set and the
// generator's actual output fails loudly (via the `newKeys.length === 62` assertion) instead
// of silently under-testing.
test('generated kernels for the 21 new stateful/points/render effects bind and emit finite pixels over a 2x2 context', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const newEffectIds = new Set([
    'filter/convolutionFeedback', 'filter/feedback', 'filter/motionBlur', 'filter/temporalAberration',
    'synth/cellularAutomata', 'synth/mnca', 'synth/navierStokes', 'synth/reactionDiffusion',
    'points/attractor', 'points/buddhabrot', 'points/dla', 'points/flock', 'points/flow',
    'points/hydraulic', 'points/lenia', 'points/life', 'points/physarum', 'points/physical',
    'render/pointsEmit', 'render/pointsRender', 'render/pointsBillboardRender',
  ])
  const newKeys = Object.keys(canonicalKernelFactories).filter((key) => newEffectIds.has(key.split(':')[0])).sort()
  assert.equal(newKeys.length, 63)

  for (const key of newKeys) {
    const [effectId, program] = key.split(':')
    const definition = effectCatalog.find((effect) => effect.id === effectId)
    assert.ok(definition, `${key}: owning effect definition not found in effectCatalog`)
    const pass = definition.passes.find((candidate) => candidate.program === program)
    assert.ok(pass, `${key}: owning pass definition not found`)

    const params = definition.normalizeArguments([])
    // The particle definitions' texture-source globals (points/dla's `fieldTex`,
    // render/pointsEmit's `diffuseTex`, ...) are surface-typed parameters whose default is
    // the chained input, so `buildBindings` resolves them from the chain's current surface.
    // Supply the same mid-gray 2x2 dummy the per-pass textures below use.
    const current = new Surface(2, 2)
    current.clear([0.5, 0.5, 0.5, 1])
    const bindings = renderer.buildBindings(definition, params, [], current, new Map(), { width: 2, height: 2, externalTextures: {} })
    const uniforms = renderer.passUniforms(pass, params, bindings.uniforms)

    // Dummy mid-gray 2x2 surfaces for every sampler2D uniform this specific pass declares
    // (pass.inputs is the authoritative uniform-name set — independent of buildBindings, which
    // only resolves the pipeline's own `inputTex`/surface-typed params, not a pass's internal
    // multi-texture reads like xyzTex/velTex/fbTex/h1../trailTex/...).
    const textures = {}
    for (const uniformName of Object.keys(pass.inputs ?? {})) {
      const surface = new Surface(2, 2)
      surface.clear([0.5, 0.5, 0.5, 1])
      textures[uniformName] = surface
    }

    const factory = canonicalKernelFactories[key]
    assert.equal(typeof factory, 'function', `${key}: missing generated factory`)
    const outputNames = Array.isArray(factory.outputNames) ? factory.outputNames : null
    if (outputNames) assert.equal(outputNames.length, pass.drawBuffers, `${key}: factory.outputNames length must match the pass's declared drawBuffers`)
    const outputCount = outputNames ? outputNames.length : 1

    const kernel = bindCanonicalKernel(factory, {
      width: 2,
      height: 2,
      time: 0.25,
      frame: 1,
      deltaTime: 1 / 60,
      seed: 3,
      uniforms,
      textures,
    })

    const resolution = new Float32Array([2, 2])
    for (let y = 0; y < 2; y += 1) {
      for (let x = 0; x < 2; x += 1) {
        const out = new Float32Array(outputCount * 4)
        const context = {
          fragCoord: new Float32Array([x + 0.5, y + 0.5]),
          uv: new Float32Array([(x + 0.5) / 2, (y + 0.5) / 2]),
          resolution,
        }
        kernel(context, out)
        assert.ok(out.every(Number.isFinite), `${key}: produced non-finite output at pixel (${x}, ${y}): ${out}`)
      }
    }
  }
})

test('generated kernels for the volume and explicit-loop effects bind and emit finite pixels over a 2x2 context', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const volumeAndLoopEffectIds = new Set([
    'classicNoisedeck/shapes3d',
    'filter3d/flow3d', 'filter3d/palette3d',
    'render/loopBegin', 'render/loopEnd', 'render/render3d', 'render/renderCubemap3d',
    'render/renderCubemapSurface', 'render/renderLandscape3d', 'render/renderLit3d',
    'synth3d/cell3d', 'synth3d/cellularAutomata3d', 'synth3d/flythrough3d',
    'synth3d/fractal3d', 'synth3d/noise3d', 'synth3d/reactionDiffusion3d', 'synth3d/shape3d',
  ])
  const generatedKeys = Object.keys(canonicalKernelFactories)
    .filter((key) => volumeAndLoopEffectIds.has(key.split(':')[0]))
    .sort()
  assert.equal(generatedKeys.length, 20)

  for (const key of generatedKeys) {
    const [effectId, program] = key.split(':')
    const definition = effectCatalog.find((effect) => effect.id === effectId)
    assert.ok(definition, `${key}: owning effect definition not found in effectCatalog`)
    const pass = definition.passes.find((candidate) => candidate.program === program)
    assert.ok(pass, `${key}: owning pass definition not found`)

    const args = definition.params.volumeSize ? [{ name: 'volumeSize', value: 2 }] : []
    // The canonical Mandelbulb branch has intentional interior singularities
    // (`acos(z/r)` at r=0); Mandelbox exercises the same generated volume/MRT
    // path without turning that source behavior into a CPU-port failure.
    if (effectId === 'synth3d/flythrough3d') args.push({ name: 'type', value: 1 })
    const params = definition.normalizeArguments(args)
    const bindings = renderer.buildBindings(definition, params, [], null, new Map(), {
      width: 2, height: 2, externalTextures: {},
    })
    const uniforms = renderer.passUniforms(pass, params, bindings.uniforms)
    const textures = {}
    for (const uniformName of Object.keys(pass.inputs ?? {})) {
      const surface = new Surface(2, 4)
      surface.clear([0.5, 0.5, 0.5, 1])
      textures[uniformName] = surface
    }

    const factory = canonicalKernelFactories[key]
    assert.equal(typeof factory, 'function', `${key}: missing generated factory`)
    const outputNames = Array.isArray(factory.outputNames) ? factory.outputNames : null
    if (outputNames) {
      assert.equal(outputNames.length, pass.drawBuffers, `${key}: factory.outputNames length must match drawBuffers`)
    }
    const outputCount = outputNames ? outputNames.length : 1
    const kernel = bindCanonicalKernel(factory, {
      width: 2,
      height: 4,
      time: 0.25,
      frame: 1,
      deltaTime: 1 / 60,
      seed: 3,
      uniforms,
      textures,
    })

    const out = new Float32Array(outputCount * 4)
    kernel({
      fragCoord: new Float32Array([0.5, 0.5]),
      uv: new Float32Array([0.25, 0.125]),
      resolution: new Float32Array([2, 4]),
    }, out)
    assert.ok(out.every(Number.isFinite), `${key}: produced non-finite output: ${out}`)
  }
})

// Catalog-wide invariant (independent of the 62-key `newEffectIds` slice above): every MRT pass
// anywhere in all 205 records must resolve to a factory carrying a matching `outputNames` array.
// The `if (outputNames)` check above only fires when `factory.outputNames` already exists; if a
// future kernel regeneration ever dropped `outputNames` from an MRT factory, that conditional
// would stay silent while the renderer's own `pass.drawBuffers >= 2 && Array.isArray(factory.
// outputNames)` guard (src/runtime/renderer.js) quietly fell through to the single-output code
// path, writing only the first destination. This sweep asserts the precondition directly instead
// of behind an `if`. It also asserts the reverse direction: every name a pass DECLARES in
// `pass.outputs` must appear in `outputNames`, and vice versa (same count, same name set) - so a
// catalog-authoring typo (an output added to one but not the other) fails loudly here instead of
// silently dropping a destination or writing to a name nothing reads.
test('every MRT pass in the full 205-effect catalog has a factory.outputNames array matching drawBuffers and pass.outputs', () => {
  let mrtPassCount = 0
  for (const effect of effectCatalog) {
    for (const pass of effect.passes) {
      if (!(pass.drawBuffers >= 2)) continue
      mrtPassCount += 1
      const key = `${effect.id}:${pass.program}`
      const factory = kernelFactories.get(key)
      assert.equal(typeof factory, 'function', `${key}: missing kernel factory for an MRT pass`)
      assert.ok(Array.isArray(factory.outputNames), `${key}: MRT pass (drawBuffers=${pass.drawBuffers}) factory must carry an outputNames array`)
      assert.equal(factory.outputNames.length, pass.drawBuffers, `${key}: factory.outputNames length must match the pass's declared drawBuffers`)

      const declaredOutputs = Object.keys(pass.outputs ?? {}).sort()
      const factoryOutputs = [...factory.outputNames].sort()
      assert.deepEqual(factoryOutputs, declaredOutputs, `${key}: factory.outputNames must exactly cover pass.outputs's keys (no unused declaration, no undeclared name)`)
    }
  }
  // 11 points/render passes plus 10 volume passes, per docs/EFFECTS.md and the final review,
  // plus 3 more from reference 0ed489ec's landscape/heightfield release (synth3d/heightmap3d's
  // precompute, render/renderLandscape3d's render, points/heightGrid's agent - each drawBuffers
  // 2 or 3) - fails loudly (rather than vacuously passing on zero iterations) if the catalog's
  // MRT set ever shrinks or grows without this test being revisited.
  assert.equal(mrtPassCount, 24, 'expected exactly 24 MRT (drawBuffers >= 2) passes in the full catalog')
})
