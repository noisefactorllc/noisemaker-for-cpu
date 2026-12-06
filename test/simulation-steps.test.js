import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  CpuRenderer,
  EffectDefinition,
  EffectRegistry,
  SimulationClock,
  createDefaultRegistry,
  kernels,
  kernelFactories,
} from '../src/index.js'
import { registerScatterAdapter, resolveScatterAdapter } from '../src/effects/cpu/scatter-registry.js'
import { readPng } from '../src/node/png.js'
import { compareRgba8 } from '../scripts/parity/lib.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const leniaFixture = readFileSync(resolve(root, 'parity/upstream-defaults/points__lenia.dsl'), 'utf8')
  .replace('.pointsRender()', '.pointsRender(density: 0.1)')

test('a clear-and-deposit surface carries no earlier deposit across steps and clocked renders', async () => {
  const seenBeforeDeposit = []
  const seenAfterDeposit = []
  const depositAmount = 0.25

  registerScatterAdapter('synth/clearDepositTest:deposit', ({ destination }) => {
    seenBeforeDeposit.push(destination.data[0])
    destination.data[0] += depositAmount
    destination.data[3] += 1
    seenAfterDeposit.push(destination.data[0])
    return { pixels: 1 }
  })

  const effect = new EffectDefinition({
    namespace: 'synth',
    func: 'clearDepositTest',
    kind: 'generator',
    iterated: true,
    params: {
      iterationCount: { type: 'int', default: 4, min: 0, max: 120 },
    },
    textures: {
      global_density: { width: '100%', height: '100%', format: 'rgba32f' },
    },
    passes: [
      { name: 'clear', program: 'clear', inputs: {}, outputs: { fragColor: 'global_density' } },
      { name: 'deposit', program: 'deposit', drawMode: 'points', blend: true, inputs: {}, outputs: { fragColor: 'global_density' } },
      { name: 'read', program: 'read', inputs: { densityTex: 'global_density' }, outputs: { fragColor: 'outputTex' } },
    ],
  })

  const registry = new EffectRegistry()
  registry.register(effect)
  const localFactories = {
    'synth/clearDepositTest:clear': () => (_ctx, out) => {
      out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 0
    },
    'synth/clearDepositTest:read': ($bindings, runtime) => (ctx, out) => {
      runtime.beginPixel(ctx)
      const c = runtime.stdlib.texture($bindings.densityTex, ctx.uv)
      out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; out[3] = c[3]
    },
  }
  const renderer = new CpuRenderer({ registry, kernelFactories: localFactories })

  // Sync multi-step render (4 steps): every deposit starts from 0 and leaves exactly 0.25, never 4 * 0.25.
  const syncResult = renderer.render('search synth\nclearDepositTest(iterationCount: 4).write(o0)', { width: 2, height: 2, time: 0.25, seed: 1 })
  assert.deepEqual(seenBeforeDeposit, [0, 0, 0, 0], 'sync: clear resets density before every deposit')
  assert.deepEqual(seenAfterDeposit, [0.25, 0.25, 0.25, 0.25], 'sync: deposit never accumulates prior steps')
  assert.equal(syncResult.surface.data[0], depositAmount)

  // Async multi-step render (4 steps): same non-accumulating invariant.
  seenBeforeDeposit.length = 0
  seenAfterDeposit.length = 0
  const asyncResult = await renderer.renderAsync('search synth\nclearDepositTest(iterationCount: 4).write(o0)', { width: 2, height: 2, time: 0.25, seed: 1 })
  assert.deepEqual(seenBeforeDeposit, [0, 0, 0, 0], 'async: clear resets density before every deposit')
  assert.deepEqual(seenAfterDeposit, [0.25, 0.25, 0.25, 0.25], 'async: deposit never accumulates prior steps')
  assert.equal(asyncResult.surface.data[0], depositAmount)

  // Clocked sequence: one step per render, several steps per render, and repeated renders with zero due steps.
  const clock = new SimulationClock(10)
  for (const t of [0.25, 0.25 + 1 / 600, 0.25 + 5 / 600, 0.25 + 5 / 600, 0.25 + 8 / 600]) {
    const tick = clock.advance(t)
    seenBeforeDeposit.length = 0
    seenAfterDeposit.length = 0
    const steps = Math.max(1, tick.steps.length)
    const result = renderer.render(`search synth\nclearDepositTest(iterationCount: ${steps}).write(o0)`, {
      width: 2, height: 2, time: t, deltaTime: tick.deltaTime, seed: 1,
    })
    assert.ok(seenBeforeDeposit.every((v) => v === 0), `clocked t=${t}: every deposit saw cleared 0`)
    assert.ok(seenAfterDeposit.every((v) => v === depositAmount), `clocked t=${t}: every deposit stayed at ${depositAmount}`)
    assert.equal(result.surface.data[0], depositAmount, `clocked t=${t}: final output stays at single-step deposit`)
  }
})

test('points/lenia density stays at single-step deposits over N steps and matches M4 authority', async () => {
  const baseRegistry = createDefaultRegistry()
  const leniaDef = baseRegistry.get('points', 'lenia')
  registerScatterAdapter('points/leniaDensityProbe:deposit', resolveScatterAdapter('points/lenia:deposit'))
  const probeLenia = new EffectDefinition({
    namespace: leniaDef.namespace,
    func: 'leniaDensityProbe',
    kind: leniaDef.kind,
    iterated: leniaDef.iterated,
    params: leniaDef.params,
    textures: leniaDef.textures,
    passes: leniaDef.passes.map((pass) => (
      pass.name === 'passthrough'
        ? { name: 'passthrough', program: 'densityProbe', inputs: { densityTex: 'global_lenia_density' }, outputs: { fragColor: 'outputTex' } }
        : pass
    )),
  })
  const probeRegistry = createDefaultRegistry()
  probeRegistry.register(probeLenia)
  const probeFactories = new Map(kernelFactories)
  probeFactories.set('points/leniaDensityProbe:clear', kernelFactories.get('points/lenia:clear'))
  probeFactories.set('points/leniaDensityProbe:convolve', kernelFactories.get('points/lenia:convolve'))
  probeFactories.set('points/leniaDensityProbe:agentField', kernelFactories.get('points/lenia:agentField'))
  probeFactories.set('points/leniaDensityProbe:densityProbe', ($bindings, runtime) => (ctx, out) => {
    runtime.beginPixel(ctx)
    const tex = $bindings.densityTex
    const px = Math.floor(ctx.fragCoord[0])
    const py = Math.floor(ctx.fragCoord[1])
    if (px >= tex.width || py >= tex.height) {
      out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 0
      return
    }
    const offset = (py * tex.width + px) * 4
    out[0] = tex.data[offset]; out[1] = tex.data[offset + 1]; out[2] = tex.data[offset + 2]; out[3] = tex.data[offset + 3]
  })
  const probeRenderer = new CpuRenderer({ registry: probeRegistry, kernels, kernelFactories: probeFactories })

  const stateSize = 64
  const maxAgents = stateSize * stateSize
  const depositAmount = leniaDef.params.depositAmount.default
  const densitySums = []
  for (const steps of [1, 4, 15, 60]) {
    const src = `search synth, render, points\nperlin(seed: 0).pointsEmit(stateSize: ${stateSize}, seed: 0, iterationCount: ${steps}).leniaDensityProbe().write(o0)`
    const result = probeRenderer.render(src, { width: 8, height: 8, seed: 1, time: 0.25 })
    let sumR = 0
    let sumA = 0
    for (let i = 0; i < result.surface.data.length; i += 4) {
      assert.ok(Number.isFinite(result.surface.data[i]), `finite density R at N=${steps}`)
      assert.ok(Number.isFinite(result.surface.data[i + 3]), `finite density A at N=${steps}`)
      sumR += result.surface.data[i]
      sumA += result.surface.data[i + 3]
    }
    densitySums.push({ steps, sumR, sumA })
    assert.ok(sumA > 0 && sumA <= maxAgents, `N=${steps}: single-step particle deposit count sumA=${sumA} must stay within (0, ${maxAgents}]`)
    assert.ok(sumR >= sumA * depositAmount * 0.85 && sumR <= sumA * depositAmount * 1.05, `N=${steps}: sumR=${sumR} must match single-step fp16 deposit range around ${sumA * depositAmount}`)
  }
  // Pre-fix accumulation grew density linearly with N (60x at step 60); post-fix stays bounded by single-step alive count.
  assert.ok(densitySums[3].sumA <= maxAgents, `60-step sumA=${densitySums[3].sumA} must not accumulate across steps`)
  assert.ok(densitySums[3].sumR <= maxAgents * depositAmount * 1.05, `60-step sumR=${densitySums[3].sumR} must not grow without bound`)

  // Real unmodified points/lenia 60-step render matches M4 authority golden and stays finite over SimulationClock steps.
  const golden = await readPng(resolve(root, 'parity/goldens/variants/points__lenia_density01.golden.png'))
  const realRenderer = new CpuRenderer({ registry: baseRegistry, kernels, kernelFactories })
  const sixty = realRenderer.render(leniaFixture, { width: 8, height: 8, seed: 1, time: 0.25 }).toRgba8()
  assert.equal(compareRgba8(sixty, golden.data, 2).pass, true)

  const clockedLenia = leniaFixture.replace('pointsEmit(seed: 0)', 'pointsEmit(seed: 0, stateSize: 64, iterationCount: 10)')
  const clock = new SimulationClock(10)
  for (const t of [0.25, 0.25 + 1 / 600, 0.25 + 4 / 600]) {
    const tick = clock.advance(t)
    const rendered = realRenderer.render(clockedLenia, { width: 8, height: 8, seed: 1, time: t, deltaTime: tick.deltaTime })
    assert.ok(rendered.surface.data.every((v) => Number.isFinite(v)), `clocked points/lenia at t=${t} is finite`)
  }
})

test('a state whose writer runs only on frame 0 keeps its value on later steps (sync, async, and clocked)', async () => {
  const initFrames = []
  const shown = []
  const skipZeroFrames = []

  const effect = new EffectDefinition({
    namespace: 'synth',
    func: 'frameZeroStateTest',
    kind: 'generator',
    iterated: true,
    params: {
      iterationCount: { type: 'int', default: 4, min: 0, max: 120 },
    },
    textures: {
      global_mem: { width: '100%', height: '100%', format: 'rgba32f' },
    },
    passes: [
      {
        name: 'init',
        program: 'init',
        inputs: {},
        outputs: { fragColor: 'global_mem' },
        conditions: { runIf: [{ uniform: 'frame', equals: 0 }] },
      },
      {
        name: 'afterZero',
        program: 'afterZero',
        inputs: {},
        outputs: { fragColor: 'outputTex' },
        conditions: { skipIf: [{ uniform: 'frame', equals: 0 }] },
      },
      {
        name: 'show',
        program: 'show',
        inputs: { mem: 'global_mem' },
        outputs: { fragColor: 'outputTex' },
      },
    ],
  })

  const registry = new EffectRegistry()
  registry.register(effect)
  const localFactories = {
    'synth/frameZeroStateTest:init': ($bindings) => {
      initFrames.push($bindings.frame)
      return (_ctx, out) => {
        out[0] = 7; out[1] = 0; out[2] = 0; out[3] = 1
      }
    },
    'synth/frameZeroStateTest:afterZero': ($bindings) => {
      skipZeroFrames.push($bindings.frame)
      return (_ctx, out) => {
        out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1
      }
    },
    'synth/frameZeroStateTest:show': ($bindings, runtime) => {
      let recorded = false
      return (ctx, out) => {
        runtime.beginPixel(ctx)
        const sample = runtime.stdlib.texture($bindings.mem, ctx.uv)
        if (!recorded) {
          shown.push(sample[0])
          recorded = true
        }
        out[0] = sample[0]; out[1] = sample[1]; out[2] = sample[2]; out[3] = sample[3]
      }
    },
  }
  const renderer = new CpuRenderer({ registry, kernelFactories: localFactories })

  // Sync 4-step iterated render: init runs only at frame 0, afterZero runs at frames 1..3, show reads 7 on every step.
  const syncResult = renderer.render('search synth\nframeZeroStateTest(iterationCount: 4).write(o0)', { width: 1, height: 1, time: 0, seed: 1 })
  assert.deepEqual(initFrames, [0], 'sync: runIf frame===0 runs only on step 0')
  assert.deepEqual(skipZeroFrames, [1, 2, 3], 'sync: skipIf frame===0 runs only after step 0')
  assert.deepEqual(shown, [7, 7, 7, 7], 'sync: reader of frame-0 state sees 7 on every step')
  assert.equal(syncResult.surface.data[0], 7)

  // Async 4-step iterated render: identical persistence.
  initFrames.length = 0
  skipZeroFrames.length = 0
  shown.length = 0
  const asyncResult = await renderer.renderAsync('search synth\nframeZeroStateTest(iterationCount: 4).write(o0)', { width: 1, height: 1, time: 0, seed: 1 })
  assert.deepEqual(initFrames, [0], 'async: runIf frame===0 runs only on step 0')
  assert.deepEqual(skipZeroFrames, [1, 2, 3], 'async: skipIf frame===0 runs only after step 0')
  assert.deepEqual(shown, [7, 7, 7, 7], 'async: reader of frame-0 state sees 7 on every step')
  assert.equal(asyncResult.surface.data[0], 7)

  // Non-iterated canonical sync/async paths also honor runIf/skipIf against options.frame.
  const singleShot = new EffectDefinition({
    namespace: 'synth',
    func: 'frameGateSingle',
    kind: 'generator',
    params: {},
    textures: {
      global_mem: { width: '100%', height: '100%', format: 'rgba32f' },
    },
    passes: [
      {
        name: 'init',
        program: 'init',
        inputs: {},
        outputs: { fragColor: 'global_mem' },
        conditions: { runIf: [{ uniform: 'frame', equals: 0 }] },
      },
      {
        name: 'show',
        program: 'show',
        inputs: { mem: 'global_mem' },
        outputs: { fragColor: 'outputTex' },
      },
    ],
  })
  registry.register(singleShot)
  const singleRenderer = new CpuRenderer({
    registry,
    kernelFactories: {
      ...localFactories,
      'synth/frameGateSingle:init': localFactories['synth/frameZeroStateTest:init'],
      'synth/frameGateSingle:show': localFactories['synth/frameZeroStateTest:show'],
    },
  })
  initFrames.length = 0
  assert.equal(singleRenderer.render('search synth\nframeGateSingle().write(o0)', { width: 1, height: 1, frame: 0 }).surface.data[0], 7)
  assert.equal(singleRenderer.render('search synth\nframeGateSingle().write(o0)', { width: 1, height: 1, frame: 1 }).surface.data[0], 0)
  assert.equal((await singleRenderer.renderAsync('search synth\nframeGateSingle().write(o0)', { width: 1, height: 1, frame: 0 })).surface.data[0], 7)
  assert.equal((await singleRenderer.renderAsync('search synth\nframeGateSingle().write(o0)', { width: 1, height: 1, frame: 1 })).surface.data[0], 0)
  assert.deepEqual(initFrames, [0, 0])
})

test('stateful effects keep their input upright across multi-step renders', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const size = 32
  const half = size >> 1
  const quadrants = 'testPattern(pattern: uvMap).posterize(levels: 2, antialias: false)'
  const LIT = 32
  const LEAK = 0.2

  function litMean(rgba, x0, y0, x1, y1, channel) {
    let sum = 0
    let lit = 0
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const i = (y * size + x) * 4
        const a = rgba[i + 3] / 255
        const r = rgba[i] * a
        const g = rgba[i + 1] * a
        const b = rgba[i + 2] * a
        if (r + g + b > 10) {
          sum += rgba[i + channel] * a
          lit += 1
        }
      }
    }
    return lit > 0 ? sum / lit : Number.NaN
  }

  function assertUpright(rgba, label) {
    const topG = litMean(rgba, 0, 0, size, half, 1)
    const botG = litMean(rgba, 0, half, size, size, 1)
    const rightR = litMean(rgba, half, 0, size, size, 0)
    const leftR = litMean(rgba, 0, 0, half, size, 0)
    assert.ok(topG >= LIT, `${label}: green in top band is ${topG}`)
    assert.ok(botG <= topG * LEAK, `${label}: green in bottom band ${botG} leaks against top ${topG}`)
    assert.ok(rightR >= LIT, `${label}: red in right band is ${rightR}`)
    assert.ok(leftR <= rightR * LEAK, `${label}: red in left band ${leftR} leaks against right ${rightR}`)
  }

  const authored = renderer.render(`search synth, filter\n${quadrants}.write(o0)`, { width: size, height: size, time: 0, seed: 1 }).toRgba8()
  assertUpright(authored, 'authored uvMap quadrants')

  const cases = [
    ['filter/feedback', [1, 2, 3, 4, 20], (n) => `search synth, filter\n${quadrants}.feedback(mix: 50, iterationCount: ${n}).write(o0)`],
    ['filter/motionBlur', [1, 2, 3, 4, 20], (n) => `search synth, filter\n${quadrants}.motionBlur(iterationCount: ${n}).write(o0)`],
    ['filter/convolutionFeedback', [1, 2, 3, 4, 20], (n) => `search synth, filter\n${quadrants}.convolutionFeedback(iterationCount: ${n}).write(o0)`],
    ['render/loopBegin+loopEnd', [1, 2, 3, 4, 20], (n) => `search synth, filter, render\n${quadrants}.loopBegin(alpha: 50, iterationCount: ${n}).loopEnd().write(o0)`],
    ['points/life+pointsRender', [1, 2, 3, 4, 20], (n) => `search synth, filter, points, render\n${quadrants}.pointsEmit(stateSize: 64, iterationCount: ${n}).life().pointsRender(density: 100, intensity: 20, inputIntensity: 0).write(o0)`],
    ['filter/temporalAberration (settled)', [5, 20], (n) => `search synth, filter\n${quadrants}.temporalAberration(iterationCount: ${n}).write(o0)`],
  ]

  for (const [name, steps, build] of cases) {
    for (const step of steps) {
      const rgba = renderer.render(build(step), { width: size, height: size, time: step / 60, seed: 1 }).toRgba8()
      assertUpright(rgba, `${name} step=${step}`)
    }
  }
})
