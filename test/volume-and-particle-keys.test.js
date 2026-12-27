// Volume buffers (write3d/read3d) and labelled particle emitters (pointsEmit _id) must own
// distinct state keys on the CPU 2.x compiler/renderer: no aliasing across volume names and no
// shared xyz/vel/rgba ownership between two emitters.
import assert from 'node:assert/strict'
import test from 'node:test'

import { compileDsl, createDefaultRegistry, kernelFactories, kernels, CpuRenderer } from '../src/index.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'

const SEARCH = 'search synth, synth3d, points, render'

const atlas = () => ({
  width: { param: 'volumeSize', default: 4 },
  height: { param: 'volumeSize', power: 2, default: 16 },
  format: 'rgba16f',
})

// Tagged-seed volume fixture: each generator writes its own tag into the volume atlas, so a
// volume that aliases another name reads back the wrong tag.
function volumeRegistry() {
  const registry = new EffectRegistry()
  for (const effect of createDefaultRegistry().list()) registry.register(effect)
  registry.register(new EffectDefinition({
    namespace: 'synth3d', func: 'tagSeed', kind: 'generator', domain: 'volume-generator',
    params: {
      volumeSize: { type: 'int', default: 4, uniform: 'volumeSize' },
      tag: { type: 'float', default: 0, min: 0, max: 1, uniform: 'tag' },
    },
    textures: { volumeCache: atlas(), geoBuffer: atlas() },
    passes: [{
      name: 'seed', program: 'seed', drawBuffers: 2,
      viewport: { width: atlas().width, height: atlas().height },
      inputs: {}, outputs: { color: 'volumeCache', geoOut: 'geoBuffer' },
    }],
    outputTex3d: 'volumeCache', outputGeo: 'geoBuffer',
  }))
  registry.register(new EffectDefinition({
    namespace: 'render', func: 'tagRender', kind: 'filter', domain: 'volume-renderer',
    params: { volumeSize: { type: 'int', default: 4, uniform: 'volumeSize' } },
    textures: {},
    passes: [{
      name: 'render', program: 'render',
      inputs: { volumeCache: 'inputTex3d', analyticalGeo: 'inputGeo' },
      outputs: { fragColor: 'outputTex' },
    }],
    outputTex3d: 'inputTex3d', outputGeo: 'inputGeo',
  }))
  const factories = new Map(kernelFactories)
  factories.set('synth3d/tagSeed:seed', ($bindings, runtime) => (context, out) => {
    runtime.beginPixel(context)
    out[0] = $bindings.tag; out[1] = 0; out[2] = 0; out[3] = 1
    out[4] = 0; out[5] = $bindings.tag; out[6] = 0; out[7] = 1
  })
  factories.set('render/tagRender:render', ($bindings, runtime) => (context, out) => {
    runtime.beginPixel(context)
    const volume = runtime.stdlib.texture($bindings.volumeCache, [0.5, 0.5])
    out[0] = volume[0]; out[1] = 0; out[2] = 0; out[3] = 1
  })
  return { registry, renderer: new CpuRenderer({ registry, kernelFactories: factories, tileRows: 2 }) }
}

const VOLUME_BODY = [
  'tagSeed(volumeSize: 4, tag: 0.2).write3d(vol0, geo0)',
  'tagSeed(volumeSize: 8, tag: 0.6).write3d(vol1, geo1)',
  'read3d(vol0, geo0).tagRender(volumeSize: 4).write(o0)',
  'read3d(vol1, geo1).tagRender(volumeSize: 8).write(o1)',
].join('\n')

test('distinct write3d/read3d volume names stay isolated instead of aliasing one buffer', () => {
  const program = (output) => `${SEARCH}\n${VOLUME_BODY}\nrender(${output})`
  const { registry, renderer } = volumeRegistry()
  const plan = compileDsl(program('o0'), registry)
  assert.deepEqual(plan.diagnostics, [])
  const writes = plan.chains.flatMap((chain) => chain.steps).filter((step) => step.kind === 'write3d')
  assert.deepEqual(writes.map((step) => step.volume), ['vol0', 'vol1'])
  assert.deepEqual(writes.map((step) => step.geometry), ['geo0', 'geo1'])
  const reads = plan.chains.flatMap((chain) => chain.steps).filter((step) => step.kind === 'read3d')
  assert.deepEqual(reads.map((step) => [step.volume, step.geometry]), [['vol0', 'geo0'], ['vol1', 'geo1']])

  const vol0 = renderer.render(program('o0'), { width: 2, height: 2 })
  const vol1 = renderer.render(program('o1'), { width: 2, height: 2 })
  // Non-vacuity: the two tags are different values, so alias detection is meaningful.
  assert.ok(Math.abs(vol0.surface.data[0] - 0.2) < 0.002, `vol0 tag: ${vol0.surface.data[0]}`)
  assert.ok(Math.abs(vol1.surface.data[0] - 0.6) < 0.002, `vol1 tag: ${vol1.surface.data[0]}`)
  assert.notEqual(vol0.surface.data[0], vol1.surface.data[0])

  // Reversing write order must not move a tag onto the other volume name.
  const reversed = `${SEARCH}\ntagSeed(volumeSize: 8, tag: 0.6).write3d(vol1, geo1)
tagSeed(volumeSize: 4, tag: 0.2).write3d(vol0, geo0)
read3d(vol0, geo0).tagRender(volumeSize: 4).write(o0)
read3d(vol1, geo1).tagRender(volumeSize: 8).write(o1)
render(o0)`
  assert.ok(Math.abs(renderer.render(reversed, { width: 2, height: 2 }).surface.data[0] - 0.2) < 0.002)
})

test('two labelled pointsEmit emitters keep independent xyz/vel/rgba state keys', () => {
  const program = [
    SEARCH,
    'noise()',
    '  .pointsEmit(_id: "e1", stateSize: x128, iterationCount: 1)',
    '  .pointsEmit(_id: "e2", stateSize: x128, iterationCount: 1)',
    '  .pointsRender(_id: "rr")',
    '  .write(o0)',
    'render(o0)',
  ].join('\n')
  const plan = compileDsl(program, createDefaultRegistry())
  assert.deepEqual(plan.diagnostics, [])

  const stateNames = ['global_xyz', 'global_vel', 'global_rgba']
  for (const name of stateNames) {
    const first = plan.elementKeys.e1.state[name]
    const second = plan.elementKeys.e2.state[name]
    assert.equal(first, `${name}_id_e1@render.pointsEmit`)
    assert.equal(second, `${name}_id_e2@render.pointsEmit`)
    assert.notEqual(first, second, `${name} is shared by both emitters`)
  }
  const e1Step = Object.values(plan.stepStateKeys).find((entry) => entry.key === 'id_e1@render.pointsEmit')
  const e2Step = Object.values(plan.stepStateKeys).find((entry) => entry.key === 'id_e2@render.pointsEmit')
  assert.notEqual(e1Step.key, e2Step.key)
  assert.deepEqual(Object.keys(e1Step.state).filter((name) => stateNames.includes(name)), stateNames)
  assert.deepEqual(Object.keys(e2Step.state).filter((name) => stateNames.includes(name)), stateNames)
  // The reader binds to exactly one owner; it must never blend both emitters' buffers.
  const rrStep = Object.values(plan.stepStateKeys).find((entry) => entry.key === 'id_rr@render.pointsRender')
  assert.equal(rrStep.shared.global_xyz.ownerKey, 'id_e2@render.pointsEmit')

  // Runtime: two emitters in one chain render deterministically and stay finite.
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const run = () => renderer.render(program, { width: 2, height: 2, seed: 3 })
  const a = run()
  const b = run()
  assert.ok(a.surface.data.every(Number.isFinite))
  assert.deepEqual([...a.surface.data], [...b.surface.data])
})
