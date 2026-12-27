import assert from 'node:assert/strict'
import test from 'node:test'

import { createDefaultRegistry, kernelFactories } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { compileDsl } from '../src/index.js'

const registry = createDefaultRegistry()

function createParticleSurfaceFixture() {
  const custom = new EffectRegistry()
  const overridden = new Set(['render/pointsEmit', 'points/flow', 'points/flock', 'points/heightGrid'])
  for (const effect of registry.list()) {
    if (!overridden.has(effect.id)) custom.register(effect)
  }

  const emitDef = new EffectDefinition({
    namespace: 'render',
    func: 'pointsEmit',
    kind: 'filter',
    iterated: true,
    params: {
      stateSize: { type: 'int', default: 2, min: 2, max: 16, uniform: 'stateSize' },
      iterationCount: { type: 'int', default: 1, min: 0, max: 10, cpuOnly: true },
      heightTex: { type: 'surface', default: 'none', colorModeUniform: 'fieldActive', unset: 'chain' },
      diffuseTex: { type: 'surface', default: 'none', colorModeUniform: 'diffuseActive', unset: 'chain' },
    },
    cooperatingGroups: [{
      group: 'particles',
      role: 'owner',
      resources: { global_xyz: 'read-write', global_vel: 'read-write', global_rgba: 'read-write' },
    }],
    textures: {
      global_xyz: { width: { param: 'stateSize', default: 2 }, height: { param: 'stateSize', default: 2 }, format: 'rgba32f' },
      global_vel: { width: { param: 'stateSize', default: 2 }, height: { param: 'stateSize', default: 2 }, format: 'rgba32f' },
      global_rgba: { width: { param: 'stateSize', default: 2 }, height: { param: 'stateSize', default: 2 }, format: 'rgba8' },
    },
    outputXyz: 'global_xyz',
    outputVel: 'global_vel',
    outputRgba: 'global_rgba',
    passes: [
      {
        name: 'init',
        program: 'init',
        drawBuffers: 3,
        inputs: { xyzTex: 'global_xyz', velTex: 'global_vel', rgbaTex: 'global_rgba', inputTex: 'inputTex', diffuseTex: 'diffuseTex' },
        outputs: { outXYZ: 'global_xyz', outVel: 'global_vel', outRGBA: 'global_rgba' },
      },
      {
        name: 'passthrough',
        program: 'passthrough',
        inputs: { inputTex: 'inputTex' },
        outputs: { fragColor: 'outputTex' },
      },
    ],
  })

  const makeBehavior = (func, { hasHeight = true, defaultSurface = 'none' } = {}) => new EffectDefinition({
    namespace: 'points',
    func,
    kind: 'filter',
    iterated: true,
    params: {
      ...(hasHeight ? { heightTex: { type: 'surface', default: defaultSurface, colorModeUniform: defaultSurface === 'none' ? 'fieldActive' : undefined, unset: 'chain' } } : {}),
      diffuseTex: { type: 'surface', default: defaultSurface, colorModeUniform: defaultSurface === 'none' ? 'diffuseActive' : undefined, unset: defaultSurface === 'none' ? 'own' : 'chain' },
    },
    cooperatingGroups: [{
      group: 'particles',
      role: 'reader-writer',
      resources: { global_xyz: 'read-write', global_vel: 'read-write', global_rgba: 'read-write' },
    }],
    passes: [
      {
        name: 'agent',
        program: 'agent',
        inputs: {
          xyzTex: 'global_xyz',
          inputTex: 'inputTex',
          ...(hasHeight ? { heightTex: 'heightTex' } : {}),
          diffuseTex: 'diffuseTex',
        },
        outputs: { fragColor: 'global_xyz' },
      },
      {
        name: 'passthrough',
        program: 'passthrough',
        inputs: { inputTex: 'inputTex' },
        outputs: { fragColor: 'outputTex' },
      },
    ],
  })

  custom.register(emitDef)
  custom.register(makeBehavior('flow', { hasHeight: true, defaultSurface: 'none' }))
  custom.register(makeBehavior('flock', { hasHeight: false, defaultSurface: 'none' }))
  custom.register(makeBehavior('heightGrid', { hasHeight: true, defaultSurface: 'inputTex' }))

  const recorded = []
  const customFactories = new Map(kernelFactories)

  const initFactory = (bindings) => {
    recorded.push({
      op: 'pointsEmit',
      diffuseActive: bindings.diffuseActive,
      fieldActive: bindings.fieldActive,
      diffuseRgb: [bindings.diffuseTex.data[0], bindings.diffuseTex.data[1], bindings.diffuseTex.data[2]],
    })
    return (_ctx, out) => {
      for (let i = 0; i < 12; i += 1) out[i] = 0
      out[8] = bindings.diffuseActive > 0.5 ? bindings.diffuseTex.data[0] : bindings.inputTex.data[0]
      out[9] = bindings.diffuseActive > 0.5 ? bindings.diffuseTex.data[1] : bindings.inputTex.data[1]
      out[10] = bindings.diffuseActive > 0.5 ? bindings.diffuseTex.data[2] : bindings.inputTex.data[2]
      out[11] = 1
    }
  }
  initFactory.outputNames = ['outXYZ', 'outVel', 'outRGBA']
  customFactories.set('render/pointsEmit:init', initFactory)
  customFactories.set('render/pointsEmit:passthrough', (bindings) => (_ctx, out) => {
    out[0] = bindings.inputTex.data[0]; out[1] = bindings.inputTex.data[1]; out[2] = bindings.inputTex.data[2]; out[3] = 1
  })

  for (const func of ['flow', 'flock', 'heightGrid']) {
    customFactories.set(`points/${func}:agent`, (bindings) => {
      recorded.push({
        op: func,
        fieldActive: bindings.fieldActive,
        diffuseActive: bindings.diffuseActive,
        heightRgb: bindings.heightTex ? [bindings.heightTex.data[0], bindings.heightTex.data[1], bindings.heightTex.data[2]] : null,
        diffuseRgb: [bindings.diffuseTex.data[0], bindings.diffuseTex.data[1], bindings.diffuseTex.data[2]],
      })
      return (_ctx, out) => { out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1 }
    })
    customFactories.set(`points/${func}:passthrough`, (bindings) => (_ctx, out) => {
      out[0] = bindings.inputTex.data[0]; out[1] = bindings.inputTex.data[1]; out[2] = bindings.inputTex.data[2]; out[3] = 1
    })
  }

  return { registry: custom, renderer: new CpuRenderer({ registry: custom, kernelFactories: customFactories }), recorded }
}

function sampleSurfaceRgb(renderer, synthExpr) {
  const out = renderer.render(`search synth\n${synthExpr}.write(o0)\nrender(o0)`, { width: 2, height: 2 })
  return [out.surface.data[0], out.surface.data[1], out.surface.data[2]]
}

test('pointsEmit forwards heightTex and diffuseTex to downstream behaviors through subchains and skipped steps', () => {
  const { renderer, recorded } = createParticleSurfaceFixture()
  const expectedHeight = sampleSurfaceRgb(renderer, 'noise(seed: 11)')
  const expectedDiffuse = sampleSurfaceRgb(renderer, 'noise(seed: 29)')
  recorded.length = 0
  const dsl = [
    'search synth, render, points',
    'noise(seed: 11).write(o1)',
    'noise(seed: 29).write(o2)',
    'noise(seed: 3).subchain(name: "p", id: "s0") {',
    '  .pointsEmit(heightTex: read(o1), diffuseTex: read(o2))',
    '  .flock(_skip: true)',
    '  .flow()',
    '  .flock()',
    '  .heightGrid()',
    '}.write(o0)',
    'render(o0)',
  ].join('\n')
  renderer.render(dsl, { width: 2, height: 2 })

  const emit = recorded.find((e) => e.op === 'pointsEmit')
  const flow = recorded.find((e) => e.op === 'flow')
  const flock = recorded.find((e) => e.op === 'flock')
  const grid = recorded.find((e) => e.op === 'heightGrid')

  assert.equal(emit.diffuseActive, 1)
  assert.deepEqual(emit.diffuseRgb, expectedDiffuse)

  assert.equal(flow.fieldActive, 1)
  assert.equal(flow.diffuseActive, 1)
  assert.deepEqual(flow.heightRgb, expectedHeight)
  assert.deepEqual(flow.diffuseRgb, expectedDiffuse)

  assert.equal(flock.diffuseActive, 1)
  assert.deepEqual(flock.diffuseRgb, expectedDiffuse)

  assert.deepEqual(grid.heightRgb, expectedHeight)
  assert.deepEqual(grid.diffuseRgb, expectedDiffuse)
})

test('behavior-side override or none stays local without clobbering emitter surfaces for later behaviors', () => {
  const { renderer, recorded } = createParticleSurfaceFixture()
  const expectedDiffuseA = sampleSurfaceRgb(renderer, 'noise(seed: 11)')
  const expectedDiffuseB = sampleSurfaceRgb(renderer, 'noise(seed: 29)')
  recorded.length = 0
  const dsl = [
    'search synth, render, points',
    'noise(seed: 11).write(o1)',
    'noise(seed: 29).write(o2)',
    'noise(seed: 3).pointsEmit(diffuseTex: read(o1)).flow(diffuseTex: read(o2)).flock().write(o0)',
    'render(o0)',
  ].join('\n')
  renderer.render(dsl, { width: 2, height: 2 })
  const flow = recorded.find((e) => e.op === 'flow')
  const flock = recorded.find((e) => e.op === 'flock')
  assert.equal(flow.diffuseActive, 1)
  assert.deepEqual(flow.diffuseRgb, expectedDiffuseB)
  assert.equal(flock.diffuseActive, 1)
  assert.deepEqual(flock.diffuseRgb, expectedDiffuseA)

  recorded.length = 0
  const clearedDsl = [
    'search synth, render, points',
    'noise(seed: 11).write(o1)',
    'noise(seed: 3).pointsEmit(diffuseTex: read(o1)).flow(diffuseTex: none).flock().write(o0)',
    'render(o0)',
  ].join('\n')
  renderer.render(clearedDsl, { width: 2, height: 2 })
  const flowNone = recorded.find((e) => e.op === 'flow')
  const flockAfterNone = recorded.find((e) => e.op === 'flock')
  assert.equal(flowNone.diffuseActive, 0)
  assert.equal(flockAfterNone.diffuseActive, 1)
  assert.deepEqual(flockAfterNone.diffuseRgb, expectedDiffuseA)
})

test('a second pointsEmit in the same chain resets forwarded heightTex and diffuseTex cleanly', () => {
  const { renderer, recorded } = createParticleSurfaceFixture()
  const expectedHeight = sampleSurfaceRgb(renderer, 'noise(seed: 11)')
  const expectedDiffuse = sampleSurfaceRgb(renderer, 'noise(seed: 29)')
  recorded.length = 0
  const dsl = [
    'search synth, render, points',
    'noise(seed: 11).write(o1)',
    'noise(seed: 29).write(o2)',
    'noise(seed: 3).pointsEmit(heightTex: read(o1), diffuseTex: read(o2)).flow().pointsEmit().flow().write(o0)',
    'render(o0)',
  ].join('\n')
  renderer.render(dsl, { width: 2, height: 2 })
  const flows = recorded.filter((e) => e.op === 'flow')
  assert.equal(flows.length, 2)
  assert.equal(flows[0].fieldActive, 1)
  assert.equal(flows[0].diffuseActive, 1)
  assert.deepEqual(flows[0].heightRgb, expectedHeight)
  assert.deepEqual(flows[0].diffuseRgb, expectedDiffuse)
  assert.equal(flows[1].fieldActive, 0)
  assert.equal(flows[1].diffuseActive, 0)
})

test('inline emitter surface subchains stay live through downstream consumers in sync and async renders', async () => {
  const { renderer, recorded } = createParticleSurfaceFixture()
  const expectedHeight = sampleSurfaceRgb(renderer, 'noise(seed: 11)')
  const expectedDiffuse = sampleSurfaceRgb(renderer, 'noise(seed: 29)')
  recorded.length = 0
  const dsl = 'search synth, render, points\nnoise(seed: 3).pointsEmit(heightTex: noise(seed: 11), diffuseTex: noise(seed: 29)).flow().flock().write(o0)\nrender(o0)'
  renderer.render(dsl, { width: 2, height: 2 })
  assert.deepEqual(recorded.find((e) => e.op === 'flow').heightRgb, expectedHeight)
  assert.deepEqual(recorded.find((e) => e.op === 'flock').diffuseRgb, expectedDiffuse)

  recorded.length = 0
  await renderer.renderAsync(dsl, { width: 2, height: 2 })
  assert.deepEqual(recorded.find((e) => e.op === 'flow').heightRgb, expectedHeight)
  assert.deepEqual(recorded.find((e) => e.op === 'flock').diffuseRgb, expectedDiffuse)
})

test('a keyed pointsEmit keeps particle texture ownership through points/life and pointsRender', () => {
  const plan = (emitArgs) => compileDsl(
    `search synth, render, points\nnoise().pointsEmit(${emitArgs}).life().pointsRender().write(o0)\nrender(o0)`,
    registry,
  )

  const keyed = plan('_id: "emit"')
  const control = plan('')
  assert.deepEqual(keyed.diagnostics, [])

  const emit = keyed.stepStateKeys[1]
  const life = keyed.stepStateKeys[2]
  const render = keyed.stepStateKeys[3]
  assert.equal(emit.op, 'render.pointsEmit')
  assert.equal(life.op, 'points.life')
  assert.equal(render.op, 'render.pointsRender')

  // Emitter-owned particle textures keep the _id key, matching the unkeyed control's node_1.
  assert.equal(emit.key, 'id_emit@render.pointsEmit')
  assert.equal(control.stepStateKeys[1].key, 'node_1')
  assert.deepEqual(emit.state, {
    global_xyz: 'global_xyz_id_emit@render.pointsEmit',
    global_vel: 'global_vel_id_emit@render.pointsEmit',
    global_rgba: 'global_rgba_id_emit@render.pointsEmit',
  })
  assert.deepEqual(control.stepStateKeys[1].state, {
    global_xyz: 'global_xyz_chain_0_node_1',
    global_vel: 'global_vel_chain_0_node_1',
    global_rgba: 'global_rgba_chain_0_node_1',
  })

  // life reads and writes the emitter's XYZ/velocity, not its own copies.
  assert.equal(life.shared.global_xyz.key, emit.state.global_xyz)
  assert.equal(life.shared.global_vel.key, emit.state.global_vel)
  assert.equal(life.shared.global_vel.ownerKey, 'id_emit@render.pointsEmit')
  assert.equal(life.shared.global_vel.ownerIdentity, 'emit')
  assert.equal(control.stepStateKeys[2].shared.global_vel.key, control.stepStateKeys[1].state.global_vel)

  // life's own data stays chain-scoped and separate from the emitter's textures.
  assert.deepEqual(life.state, {
    global_life_data: 'global_life_data_chain_0',
    global_life_base_color: 'global_life_base_color_chain_0',
  })
  assert.notEqual(life.state.global_life_data, emit.state.global_vel)
  assert.equal(Object.values(emit.state).includes(life.state.global_life_data), false)

  // pointsRender consumes the same emitter-owned XYZ/RGBA.
  assert.equal(render.shared.global_xyz.key, emit.state.global_xyz)
  assert.equal(render.shared.global_rgba.key, emit.state.global_rgba)
  assert.equal(control.stepStateKeys[3].shared.global_xyz.key, control.stepStateKeys[1].state.global_xyz)
})
