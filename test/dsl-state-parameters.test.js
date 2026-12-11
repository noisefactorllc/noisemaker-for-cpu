import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'

const registry = createDefaultRegistry()
const sourceFor = (body) => `search synth, filter\nseed 3\n${body}\nrender(o0)`
const coreCases = [
  ['numeric time', 'noise(scaleX: time).write(o0)', 'synth/noise', 'scaleX', 'time'],
  ['integer frame', 'noise(octaves: frame).write(o0)', 'synth/noise', 'octaves', 'frame'],
  ['boolean time', 'noise(wrap: time).write(o0)', 'synth/noise', 'wrap', 'time'],
  ['member time', 'osc2d(oscType: time).write(o0)', 'synth/osc2d', 'oscType', 'time'],
  ['channel time', 'noise().channel(channel: time).write(o0)', 'filter/channel', 'channel', 'time'],
  ['choice time', 'noise(colorMode: time).write(o0)', 'synth/noise', 'colorMode', 'time'],
  ['palette time', 'noise().palette(index: time).write(o0)', 'filter/palette', 'index', 'time'],
  ['used binding', 'let t = time\nnoise(scaleX: t).write(o0)', 'synth/noise', 'scaleX', 'time'],
  ['used frame binding', 'let t = frame\nnoise(octaves: t).write(o0)', 'synth/noise', 'octaves', 'frame'],
]
const cases = [
  ...coreCases,
  ['part override', 'part p {\nlet k = 1\nnoise(scaleX: k)\n}\nuse(p, k: time).write(o0)', 'synth/noise', 'scaleX', 'time'],
  ['picked state', 'noise(scaleX: pick(4, time)).write(o0)', 'synth/noise', 'scaleX', 'time'],
]

function observedRenderer(effectId, name, observed, includeState = false) {
  const definition = registry.list().find((entry) => entry.id === effectId)
  const param = definition.params[name]
  const key = `${effectId}:${definition.passes[0].program}`
  const factory = kernelFactories.get(key)
  assert.equal(typeof factory, 'function')
  const wrapped = Object.assign((bindings, ...args) => {
    const value = bindings[param.uniform ?? param.define ?? name]
    observed.push(includeState ? { value, time: bindings.time, frame: bindings.frame } : value)
    return factory(bindings, ...args)
  }, factory)
  return new CpuRenderer({ registry, kernels, kernelFactories: new Map([...kernelFactories, [key, wrapped]]) })
}

for (const [label, body, effectId, name, state] of cases) {
  test(`state parameter ${label} is reevaluated by a compiled chain`, () => {
    const observed = []
    const renderer = observedRenderer(effectId, name, observed)
    const plan = compileDsl(sourceFor(body), registry)
    for (const value of [0, 0.5, 2, 0]) {
      const surfaces = new Map()
      const owned = new Set()
      const options = { width: 2, height: 2, time: 0, frame: 0, seed: 3, externalTextures: {}, oneShot: 'ready', [state]: value }
      try {
        for (const chain of plan.chains) renderer.runChainSync(chain, surfaces, owned, options, { passes: 0, pixels: 0 })
        assert.ok(surfaces.get('o0'))
      } finally {
        renderer.cleanup(owned)
      }
    }
    assert.deepEqual(observed, name === 'wrap' ? [false, true, true, false]
      : name === 'octaves' ? [1, 1, 2, 1]
        : name === 'colorMode' ? [0, 1, 2, 0] : [0, 0.5, 2, 0])
  })
}

for (const method of ['render', 'renderAsync']) {
  for (const state of ['time', 'frame']) {
    test(`${method} reevaluates ${state} parameters for each loop iteration`, async () => {
      const observed = []
      const renderer = observedRenderer('filter/adjust', 'brightness', observed, true)
      const source = `search synth, filter, render\nsolid().loopBegin(iterationCount: 3).adjust(brightness: ${state}).loopEnd().write(o0)\nrender(o0)`
      await renderer[method](source, { width: 2, height: 2, time: 0.5, frame: 99, scheduler: async () => {} })
      assert.deepEqual(observed.map((entry) => entry.frame), [0, 1, 2])
      for (const entry of observed) assert.equal(Math.fround(entry.value), entry[state])
      assert.notEqual(observed[0].value, observed.at(-1).value)
    })
  }

  test(`${method} uses the fixed grid and a function-valued iteration count across a wrap`, async () => {
    const observed = []
    const renderer = observedRenderer('synth/noise', 'scaleX', observed, true)
    const source = 'search synth, filter\nnoise(scaleX: time).feedback(iterationCount: () => 2.5).write(o0)\nrender(o0)'
    await renderer[method](source, { width: 4, height: 4, time: 0.001, scheduler: async () => {} })
    assert.deepEqual(observed.map((entry) => entry.frame), [0, 1, 2])
    assert.deepEqual(observed.map((entry) => entry.time), [598 / 600, 599 / 600, 0].map(Math.fround))
  })

  test(`${method} evaluates a joining particle step's state parameter`, async () => {
    const observed = []
    const renderer = observedRenderer('points/attractor', 'speed', observed, true)
    const source = 'search synth, points, render\nsolid().pointsEmit(iterationCount: 2, stateSize: 4).attractor(speed: time).pointsRender().write(o0)\nrender(o0)'
    const result = await renderer[method](source, { width: 4, height: 4, time: 0.5, frame: 99, scheduler: async () => {} })
    assert.ok(result.surface.data.every(Number.isFinite))
    assert.deepEqual(observed.map((entry) => entry.frame), [0, 1])
    for (const entry of observed) assert.equal(Math.fround(entry.value), entry.time)
    assert.notEqual(observed[0].value, observed[1].value)
  })

  test(`${method} supplies primitive state booleans to the real noise kernel`, async () => {
    const observed = []
    const renderer = observedRenderer('synth/noise', 'wrap', observed)
    for (const time of [0, 0.5, 0]) {
      const options = { width: 3, height: 2, time, scheduler: async () => {} }
      const actual = await renderer[method](sourceFor('noise(wrap: time).write(o0)'), options)
      const control = new CpuRenderer({ registry, kernels, kernelFactories })
      const expected = await control[method](sourceFor(`noise(wrap: ${Boolean(time)}).write(o0)`), options)
      assert.deepEqual(actual.toRgba8(), expected.toRgba8())
    }
    assert.deepEqual(observed, [false, true, false])
  })
}

test('state values preserve unused bindings, static arguments, choice names and invalid-name controls', () => {
  const firstParams = (body) => compileDsl(sourceFor(body), registry).chains[0].steps.find((step) => step.kind === 'effect').params
  assert.equal(firstParams('let t = time\nnoise().write(o0)').scaleX, 75)
  assert.equal(firstParams('let t = frame\nnoise().write(o0)').octaves, 2)
  assert.equal(firstParams('let time = 4\nnoise(scaleX: time).write(o0)').scaleX, 4)
  assert.equal(firstParams('noise(scaleX: 2).write(o0)').scaleX, 2)
  assert.deepEqual(firstParams('solid(color: time).write(o0)').color, [0.5, 0.5, 0.5])
  const channel = compileDsl(sourceFor('noise().channel(channel: a).write(o0)'), registry).chains[0].steps[1]
  assert.equal(channel.params.channel, 3)
  assert.doesNotThrow(() => compileDsl(sourceFor('if(time){noise().write(o0)}'), registry))
  assert.throws(() => compileDsl(sourceFor('noise(scaleX: missing).write(o0)'), registry), { code: 'S003' })
  assert.throws(() => compileDsl(sourceFor('noise(scaleX: "time").write(o0)'), registry), { code: 'S001' })
  assert.throws(() => compileDsl(sourceFor('noise(wrap: "time").write(o0)'), registry), { code: 'S001' })
  assert.throws(() => compileDsl(sourceFor('osc2d(oscType: "time").write(o0)'), registry), { code: 'S001' })
})

test('state parameters match the live pinned authority evaluators at distinct render states', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  // The source pin predates the seeded part syntax; compare its state evaluator
  // with programs in the shared grammar. Composition is exercised above.
  for (const [label, body, effectId, name, state] of coreCases) {
    const source = `search synth, filter\n${body}\nrender(o0)`
    const authority = reference.compile(source)
    assert.equal(authority.accepted, true, `${label}: ${authority.errors}`)
    const parameter = authority.result.plans.flatMap((plan) => plan.chain).find((step) => step.op === effectId.replace('/', '.')).args[name]
    assert.equal(typeof parameter.fn, 'function', label)
    const observed = []
    const renderer = observedRenderer(effectId, name, observed)
    const expected = []
    for (const value of [0, 0.5, 2]) {
      const options = { width: 2, height: 2, time: 0, frame: 0, [state]: value }
      const raw = parameter.fn(options)
      const spec = registry.list().find((item) => item.id === effectId).params[name]
      expected.push(spec.type === 'int' ? Math.max(spec.min ?? -Infinity, Math.min(spec.max ?? Infinity, Math.round(raw))) : raw)
      renderer.render(source, options)
    }
    assert.deepEqual(observed, expected, label)
  }
})
