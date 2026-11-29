import test from 'node:test'
import assert from 'node:assert/strict'

import { compileCsl } from '../src/csl/compiler.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer, restorePassBackdrop, TextureBinding } from '../src/runtime/renderer.js'
import { Surface } from '../src/runtime/surface.js'

function fixture() {
  const definitions = [
    new EffectDefinition({
      namespace: 'synth', func: 'solid', kind: 'generator',
      params: { color: { type: 'color', default: [0.5, 0.5, 0.5] }, alpha: { type: 'float', default: 1 } },
      passes: [{ kernel: 'solid' }],
    }),
    new EffectDefinition({
      namespace: 'synth', func: 'seedProbe', kind: 'generator',
      params: { seed: { type: 'int', default: 1 } },
      passes: [{ kernel: 'seedProbe' }],
    }),
    new EffectDefinition({
      namespace: 'filter', func: 'invert', kind: 'filter', params: {}, passes: [{ kernel: 'invert' }],
    }),
    new EffectDefinition({
      namespace: 'filter', func: 'doubleLift', kind: 'filter', params: { amount: { type: 'float', default: 0.1 } },
      passes: [{ kernel: 'lift' }, { kernel: 'lift' }],
    }),
    new EffectDefinition({
      namespace: 'mixer', func: 'average', kind: 'mixer',
      params: { other: { type: 'surface', texture: 'otherTex' } }, passes: [{ kernel: 'average' }],
    }),
  ]
  const registry = new EffectRegistry(definitions)
  const kernels = new Map([
    ['solid', compileCsl('uniform vec3 color; uniform float alpha; vec4 main() { return vec4(color * alpha, alpha); }')],
    ['seedProbe', compileCsl('uniform int seed; vec4 main() { return vec4(float(seed) / 10.0, 0.0, 0.0, 1.0); }')],
    ['invert', compileCsl('uniform sampler2D inputTex; vec4 main() { vec4 c = texture(inputTex, uv); return vec4(vec3(1.0) - c.rgb, c.a); }')],
    ['lift', compileCsl('uniform sampler2D inputTex; uniform float amount; vec4 main() { vec4 c = texture(inputTex, uv); return vec4(c.rgb + amount, c.a); }')],
    ['average', compileCsl('uniform sampler2D inputTex; uniform sampler2D otherTex; vec4 main() { return mix(texture(inputTex, uv), texture(otherTex, uv), 0.5); }')],
  ])
  return new CpuRenderer({ registry, kernels, tileRows: 2 })
}

test('Dither palette arrays render their nearest colors without mutating shared palettes', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  // Nearest colors to white and black from the canonical palette definitions.
  const endpoints = [
    [[1, 1, 1], [0, 0, 0]],
    [[0.61, 0.74, 0.06], [0.06, 0.22, 0.06]],
    [[1, 0.6, 0], [0, 0, 0]],
    [[1, 0.945, 0.91], [0, 0, 0]],
    ...Array.from({ length: 5 }, () => [[1, 1, 1], [0, 0, 0]]),
  ]
  for (let palette = 1; palette <= 9; palette += 1) {
    for (const color of [1, 0, 1, 0]) {
      const frame = renderer.render(`search synth, filter\nsolid(color: [${color}, ${color}, ${color}]).dither(palette: ${palette}, threshold: ${color ? 0.5 : -0.5}).write(o0)\nrender(o0)`, { width: 3, height: 2 })
      const expected = [...endpoints[palette - 1][color ? 0 : 1].map(value => Math.round(Math.fround(value) * 255)), 255]
      assert.ok(frame.surface.data.every(Number.isFinite), `palette ${palette} must be finite`)
      assert.deepEqual([...frame.toRgba8()], Array.from({ length: 6 }, () => expected).flat(), `palette ${palette}, color ${color}`)
    }
  }
})

test('CpuRenderer executes generator and filter chains', () => {
  const result = fixture().render(`
    search synth, filter
    solid(color: [0.2, 0.4, 0.6]).invert().write(o0)
    render(o0)
  `, { width: 2, height: 2, seed: 7, time: 0.25 })

  const pixel = [...result.surface.data.slice(0, 4)]
  assert.ok(Math.abs(pixel[0] - 0.8) < 1e-6)
  assert.ok(Math.abs(pixel[1] - 0.6) < 1e-6)
  assert.ok(Math.abs(pixel[2] - 0.4) < 1e-6)
  assert.equal(pixel[3], 1)
  assert.equal(result.seed, 7)
  assert.equal(result.stats.passes, 2)
})

test('CpuRenderer preserves canonical effect seed defaults and explicit overrides', () => {
  const renderer = fixture()
  const inherited = renderer.render('search synth\nseedProbe().write(o0)\nrender(o0)', { width: 1, height: 1, seed: 7 })
  const explicit = renderer.render('search synth\nseedProbe(seed: 2).write(o0)\nrender(o0)', { width: 1, height: 1, seed: 7 })
  assert.throws(() => renderer.render('search synth\nseedProbe(probeSeed: 3).write(o0)\nrender(o0)', { width: 1, height: 1, seed: 7 }), /Unknown parameter "probeSeed"/)

  assert.ok(Math.abs(inherited.surface.data[0] - 0.7) < 1e-6)
  assert.ok(Math.abs(explicit.surface.data[0] - 0.2) < 1e-6)
})

test('CpuRenderer validates finite time and integer render seeds', () => {
  const renderer = fixture()
  const source = 'search synth\nsolid().write(o0)\nrender(o0)'
  assert.throws(() => renderer.render(source, { width: 1, height: 1, time: Number.NaN }), /time must be finite/)
  assert.throws(() => renderer.render(source, { width: 1, height: 1, seed: 1.5 }), /seed must be an integer/)
})

test('CpuRenderer feeds each multi-pass kernel from the previous pass', () => {
  const result = fixture().render(`
    search synth, filter
    solid(color: [0.2, 0.3, 0.4]).doubleLift(amount: 0.1).write(o0)
    render(o0)
  `, { width: 1, height: 1 })

  assert.deepEqual([...result.toRgba8()], [102, 128, 153, 255])
  assert.equal(result.stats.passes, 3)
})

test('CpuRenderer resolves mixer surface parameters', () => {
  const result = fixture().render(`
    search synth, mixer
    solid(color: [1.0, 0.0, 0.0]).write(o0)
    solid(color: [0.0, 0.0, 1.0]).write(o1)
    read(o0).average(other: o1).write(o2)
    render(o2)
  `, { width: 1, height: 1 })

  assert.deepEqual([...result.toRgba8()], [128, 0, 128, 255])
})

test('CpuRenderer sync and async paths are deterministic and byte-identical', async () => {
  const renderer = fixture()
  const source = 'search synth, filter\nsolid(color: [0.1, 0.2, 0.3]).invert().write(o0)\nrender(o0)'
  const sync = renderer.render(source, { width: 5, height: 3, seed: 4 })
  let yields = 0
  const asyncResult = await renderer.renderAsync(source, { width: 5, height: 3, seed: 4, scheduler: async () => { yields += 1 } })

  assert.deepEqual([...asyncResult.toRgba8()], [...sync.toRgba8()])
  assert.ok(yields >= 4)
})

test('CpuRenderer reports reads of unwritten surfaces', () => {
  assert.throws(
    () => fixture().render('search filter\nread(o4).invert().write(o0)\nrender(o0)', { width: 1, height: 1 }),
    /Surface o4 has not been written/,
  )
})

test('CpuRenderer configures and submits successful sync and async frames to registered sinks', async () => {
  const renderer = fixture()
  const events = []
  const sink = {
    configure(descriptor) { events.push(['configure', { ...descriptor }]) },
    submit(result, timestamp) { events.push(['submit', result, timestamp]); return true },
    close() { events.push(['close']) },
  }
  const remove = renderer.addSink(sink)
  const source = 'search synth\nsolid(color: [0.2, 0.4, 0.6]).write(o0)\nrender(o0)'

  const sync = renderer.render(source, { width: 2, height: 1, presentationTimestamp: 100 })
  const asyncResult = await renderer.renderAsync(source, { width: 3, height: 1, presentationTimestamp: 200, scheduler: async () => {} })

  assert.equal(events.length, 4)
  assert.deepEqual(events[0], ['configure', { width: 2, height: 1, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'straight', fps: 60 }])
  assert.deepEqual(events[1], ['submit', sync, 100])
  assert.deepEqual(events[2], ['configure', { width: 3, height: 1, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'straight', fps: 60 }])
  assert.deepEqual(events[3], ['submit', asyncResult, 200])
  assert.deepEqual(renderer.sinkManager.stats.get(sink), { accepted: 2, dropped: 0, failed: 0 })
  remove()
  assert.deepEqual(events.at(-1), ['close'])
})

test('CpuRenderer does not submit failed renders to sinks', () => {
  const renderer = fixture()
  let submissions = 0
  renderer.addSink({ configure() {}, submit() { submissions += 1; return true }, close() {} })

  assert.throws(() => renderer.render('search filter\nread(o4).invert().write(o0)\nrender(o0)', { width: 1, height: 1 }))
  assert.equal(submissions, 0)
})

test('CpuRenderer disposal closes sinks once while preserving existing render disposal behavior', () => {
  const renderer = fixture()
  let closes = 0
  renderer.addSink({ configure() {}, submit() { return true }, close() { closes += 1 } })

  renderer.dispose()
  renderer.dispose()

  assert.equal(closes, 1)
  assert.throws(() => renderer.addSink({ configure() {}, submit() { return true }, close() {} }), /closed/)
})

test('CpuRenderer delegates shouldDeferRender to its sinkManager', () => {
  const renderer = fixture()
  assert.equal(typeof renderer.shouldDeferRender, 'function')
  assert.equal(renderer.shouldDeferRender(), false)

  let defer = false
  const remove = renderer.addSink({
    configure() {},
    submit() { return true },
    close() {},
    deferRender() { return defer },
  })

  assert.equal(renderer.shouldDeferRender(), false)
  defer = true
  assert.equal(renderer.shouldDeferRender(), true)
  remove()
  assert.equal(renderer.shouldDeferRender(), false)
})

test('CpuRenderer passes each sink its own isolated configure, deferRender and submit errors', () => {
  const renderer = fixture()
  const configureError = new Error('configure failed')
  const deferError = new Error('defer probe failed')
  const submitError = new Error('submit failed')
  const reported = []
  let failing = false
  const failed = {
    configure() { if (failing) throw configureError },
    deferRender() { if (failing) throw deferError; return false },
    submit() { if (failing) throw submitError; return true },
    close() {},
    onError(error) { reported.push(['failed', error]) },
  }
  // A sink without onError fails exactly as before: counted and isolated.
  const silent = {
    configure() { if (failing) throw new Error('silent configure failed') },
    submit() { if (failing) throw new Error('silent submit failed'); return true },
    close() {},
  }
  // A sink whose reporter throws does not stop the render or the frame.
  let reporterCalls = 0
  const throwingReporter = {
    configure() { if (failing) throw new Error('configure failed again') },
    submit() { return true },
    close() {},
    onError() {
      reporterCalls += 1
      throw new Error('reporter failed')
    },
  }
  // A sink that does not fail sees the same calls and no report.
  const healthyCalls = []
  const healthy = {
    configure(descriptor) { healthyCalls.push(['configure', descriptor.width, descriptor.height]) },
    deferRender() { healthyCalls.push(['deferRender']); return false },
    submit(result, timestamp) { healthyCalls.push(['submit', timestamp]); return true },
    close() {},
    onError(error) { reported.push(['healthy', error]) },
  }
  renderer.addSink(failed)
  renderer.addSink(silent)
  renderer.addSink(throwingReporter)
  renderer.addSink(healthy)
  failing = true

  const frame = renderer.render('search synth\nsolid(color: [0.2, 0.4, 0.6]).write(o0)\nrender(o0)', { width: 2, height: 1, presentationTimestamp: 7 })
  const deferred = renderer.shouldDeferRender()

  assert.equal(deferred, false)
  assert.deepEqual(reported, [
    ['failed', configureError],
    ['failed', submitError],
    ['failed', deferError],
  ])
  assert.equal(reporterCalls, 1)
  assert.deepEqual(healthyCalls, [['configure', 2, 1], ['submit', 7], ['deferRender']])
  assert.deepEqual(renderer.sinkManager.stats.get(failed), { accepted: 0, dropped: 0, failed: 3 })
  assert.deepEqual(renderer.sinkManager.stats.get(silent), { accepted: 0, dropped: 0, failed: 2 })
  assert.deepEqual(renderer.sinkManager.stats.get(throwingReporter), { accepted: 1, dropped: 0, failed: 1 })
  assert.deepEqual(renderer.sinkManager.stats.get(healthy), { accepted: 1, dropped: 0, failed: 0 })
  assert.equal(frame.width, 2)
  assert.equal(frame.height, 1)
})

test('restorePassBackdrop clears a pass that declares clear and otherwise restores the previous attachment', () => {
  const previous = new Surface(2, 2)
  previous.data.fill(0.5)

  // A `clear` pass matches upstream's colour loadOp: the attachment starts
  // transparent black even when a previous attachment of the same shape exists.
  const cleared = new Surface(2, 2)
  cleared.data.fill(0.25)
  restorePassBackdrop({ clear: true }, cleared, previous)
  assert.deepEqual([...cleared.data], new Array(16).fill(0))

  // Without `clear` the previous contents accumulate across iterations.
  const restored = new Surface(2, 2)
  restorePassBackdrop({}, restored, previous)
  assert.deepEqual([...restored.data], [...previous.data])

  // A previous attachment of a different shape restores as a clear, as before.
  const mismatch = new Surface(2, 1)
  mismatch.data.fill(0.75)
  restorePassBackdrop({}, mismatch, previous)
  assert.deepEqual([...mismatch.data], new Array(8).fill(0))
})

test('canonicalDestination resolves an authored pass viewport even for a bound output', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels: new Map() })
  const definition = { id: 'test/effect', textures: { state: { width: 8, height: 8, format: 'rgba16f' } } }
  const renderOptions = { width: 16, height: 16 }
  const bound = new Surface(8, 8)
  bound.format = 'rgba32f'
  const resources = new Map([['state', new TextureBinding(bound)]])

  // Without an authored viewport the bound surface is reused at its own size.
  const reused = renderer.canonicalDestination(definition, 'state', {}, renderOptions, null, resources)
  assert.equal(reused.width, 8)
  assert.equal(reused.height, 8)
  assert.equal(reused.format, 'rgba32f')

  // An authored viewport smaller than the bound surface sizes the destination
  // to the viewport box: the pass never writes outside its viewport. The
  // declared texture format wins over the recycled surface's format.
  const boxed = renderer.canonicalDestination(definition, 'state', {}, renderOptions, { viewport: { w: 3, h: 2 } }, resources)
  assert.equal(boxed.width, 3)
  assert.equal(boxed.height, 2)
  assert.equal(boxed.format, 'rgba16f')

  // An authored viewport matching the bound surface reuses it.
  const matched = renderer.canonicalDestination(definition, 'state', {}, renderOptions, { viewport: { w: 8, h: 8 } }, resources)
  assert.equal(matched.width, 8)
  assert.equal(matched.height, 8)
  assert.equal(matched.format, 'rgba32f')
})
