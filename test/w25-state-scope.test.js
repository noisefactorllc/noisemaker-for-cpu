import assert from 'node:assert/strict'
import test from 'node:test'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { findCooperatingGroupResource, isSharedParticleResource } from '../src/runtime/state-scope.js'

const registry = createDefaultRegistry()

test('cooperatingGroups separate emitter-owned particle state from private behavior and renderer state', () => {
  const particleDsl = [
    'search synth, points, render',
    'noise()',
    '  .pointsEmit(_id: "emit", stateSize: x128)',
    '  .flow(_id: "f1")',
    '  .flow(_id: "f2")',
    '  .life(_id: "l1")',
    '  .life(_id: "l2")',
    '  .pointsRender(_id: "r1")',
    '  .pointsRender(_id: "r2")',
    '  .write(o0)',
    'render(o0)',
  ].join('\n')

  const plan = compileDsl(particleDsl, registry)
  const emitKey = 'id_emit@render.pointsEmit'
  assert.equal(plan.elementKeys.emit.state.global_xyz, `global_xyz_${emitKey}`)
  assert.equal(plan.elementKeys.emit.state.global_vel, `global_vel_${emitKey}`)
  assert.equal(plan.elementKeys.emit.state.global_rgba, `global_rgba_${emitKey}`)

  // Repeated behaviors and renderers own distinct private state and never claim emitter ownership
  assert.equal(plan.elementKeys.f1.state.global_flow_base_color, 'global_flow_base_color_id_f1@points.flow')
  assert.equal(plan.elementKeys.f2.state.global_flow_base_color, 'global_flow_base_color_id_f2@points.flow')
  assert.equal(plan.elementKeys.f1.state.global_xyz, undefined)

  assert.equal(plan.elementKeys.l1.state.global_life_data, 'global_life_data_id_l1@points.life')
  assert.equal(plan.elementKeys.l2.state.global_life_data, 'global_life_data_id_l2@points.life')
  assert.equal(plan.elementKeys.l1.state.global_xyz, undefined)

  assert.equal(plan.elementKeys.r1.state.global_points_trail, 'global_points_trail_id_r1@render.pointsRender')
  assert.equal(plan.elementKeys.r2.state.global_points_trail, 'global_points_trail_id_r2@render.pointsRender')
  assert.equal(plan.elementKeys.r1.state.global_xyz, undefined)

  // Step-level shared bindings expose emitter ownerKey and reader/writer role
  const f1Step = Object.values(plan.stepStateKeys).find((entry) => entry.key === 'id_f1@points.flow')
  assert.equal(f1Step.shared.global_xyz.group, 'particles')
  assert.equal(f1Step.shared.global_xyz.role, 'reader-writer')
  assert.equal(f1Step.shared.global_xyz.ownerKey, emitKey)
  assert.equal(f1Step.shared.global_xyz.key, `global_xyz_${emitKey}`)

  // Across-edit stability: inserting an earlier chain or filter keeps all keys identical
  const editedDsl = [
    'search synth, filter, points, render',
    'noise().write(o1)',
    'noise().invert()',
    '  .pointsEmit(_id: "emit", stateSize: x128)',
    '  .flow(_id: "f1")',
    '  .pointsRender(_id: "r1")',
    '  .write(o0)',
    'render(o0)',
  ].join('\n')
  const edited = compileDsl(editedDsl, registry)
  assert.equal(edited.elementKeys.emit.state.global_xyz, `global_xyz_${emitKey}`)
  assert.equal(edited.elementKeys.f1.state.global_flow_base_color, 'global_flow_base_color_id_f1@points.flow')
  assert.equal(edited.elementKeys.r1.state.global_points_trail, 'global_points_trail_id_r1@render.pointsRender')
})

test('loop and mesh cooperatingGroups preserve shared owner identity keys across edits', () => {
  const loop1 = compileDsl('search synth, render\nsolid().loopBegin(_id: "lb").loopEnd(_id: "le").write(o0)\nrender(o0)', registry)
  const loop2 = compileDsl('search synth, render\nnoise().write(o1)\nsolid().loopBegin(_id: "lb").loopEnd(_id: "le").write(o0)\nrender(o0)', registry)
  const loopAccumKey = 'global_accum_id_le@render.loopEnd'
  assert.equal(loop1.elementKeys.le.state.global_accum, loopAccumKey)
  assert.equal(loop2.elementKeys.le.state.global_accum, loopAccumKey)
  const lb1 = Object.values(loop1.stepStateKeys).find((entry) => entry.key === 'id_lb@render.loopBegin')
  const lb2 = Object.values(loop2.stepStateKeys).find((entry) => entry.key === 'id_lb@render.loopBegin')
  assert.equal(lb1.shared.global_accum.key, loopAccumKey)
  assert.equal(lb2.shared.global_accum.key, loopAccumKey)

  const mesh1 = compileDsl('search synth, render\nmeshLoader(_id: "ml").meshRender(_id: "mr").write(o0)\nrender(o0)', registry)
  const mesh2 = compileDsl('search synth, render\nnoise().write(o1)\nmeshLoader(_id: "ml").meshRender(_id: "mr").write(o0)\nrender(o0)', registry)
  const meshPosKey = 'global_mesh0_positions_id_ml@render.meshLoader'
  assert.equal(mesh1.elementKeys.ml.state.global_mesh0_positions, meshPosKey)
  assert.equal(mesh2.elementKeys.ml.state.global_mesh0_positions, meshPosKey)
  const mr1 = Object.values(mesh1.stepStateKeys).find((entry) => entry.key === 'id_mr@render.meshRender')
  const mr2 = Object.values(mesh2.stepStateKeys).find((entry) => entry.key === 'id_mr@render.meshRender')
  assert.equal(mr1.shared.global_mesh0_positions.key, meshPosKey)
  assert.equal(mr2.shared.global_mesh0_positions.key, meshPosKey)
})

test('a skipped particle emitter never becomes the owner downstream readers bind to', () => {
  const program = (body) => ['search synth, points, render', body, 'render(o0)'].join('\n')
  // Control: the live emitter owns the pipeline.
  const control = compileDsl(program('noise(seed: 2).pointsEmit(_id: "emit", stateSize: x64).pointsRender().write(o0)'), registry)
  const controlStep = Object.values(control.stepStateKeys).find((entry) => entry.op === 'render.pointsRender')

  // `_skip: true` compiles but never runs, so it cannot take over the particle pipeline
  // the live emitter above it opened.
  for (const body of [
    'noise(seed: 2).pointsEmit(_id: "emit", stateSize: x64).pointsEmit(_id: "dead", _skip: true).pointsRender().write(o0)',
    'noise(seed: 2).pointsEmit(_id: "emit", stateSize: x64).pointsEmit(_skip: true).pointsRender().write(o0)',
  ]) {
    const skipped = compileDsl(program(body), registry)
    assert.deepEqual(skipped.diagnostics, [])
    const renderStep = Object.values(skipped.stepStateKeys).find((entry) => entry.op === 'render.pointsRender')
    assert.equal(renderStep.shared.global_xyz.ownerOp, 'render.pointsEmit')
    assert.equal(renderStep.shared.global_xyz.ownerIdentity, 'emit')
    assert.equal(renderStep.shared.global_xyz.ownerKey, 'id_emit@render.pointsEmit')
    assert.equal(renderStep.shared.global_xyz.key, `global_xyz_id_emit@render.pointsEmit`)
    assert.deepEqual(renderStep.shared, controlStep.shared)
    // The skipped emitter declares no shared bindings and no stale key of its own.
    const dead = Object.values(skipped.stepStateKeys).filter((entry) => entry.op === 'render.pointsEmit')[1]
    assert.equal(dead.shared, undefined)
  }
})

test('coincidental global_* names without a shared cooperatingGroup never share state keys or runtime buffers', () => {
  const custom = new EffectRegistry()
  for (const effect of registry.list()) custom.register(effect)
  custom.register(new EffectDefinition({
    namespace: 'user',
    func: 'stateA',
    kind: 'filter',
    iterated: true,
    params: { iterationCount: { type: 'int', default: 1, min: 0, max: 10 } },
    textures: { global_shared_name: { width: 'screen', height: 'screen', format: 'rgba16f' } },
    passes: [{ name: 'main', program: 'main', inputs: { inputTex: 'inputTex', stateTex: 'global_shared_name' }, outputs: { fragColor: 'global_shared_name' } }],
  }))
  custom.register(new EffectDefinition({
    namespace: 'user',
    func: 'stateB',
    kind: 'filter',
    iterated: true,
    params: { iterationCount: { type: 'int', default: 1, min: 0, max: 10 } },
    textures: { global_shared_name: { width: 'screen', height: 'screen', format: 'rgba16f' } },
    passes: [{ name: 'main', program: 'main', inputs: { inputTex: 'inputTex', stateTex: 'global_shared_name' }, outputs: { fragColor: 'global_shared_name' } }],
  }))

  const plan = compileDsl('search synth, user\nsolid().stateA().stateB().write(o0)\nrender(o0)', custom)
  const stepA = Object.values(plan.stepStateKeys).find((entry) => entry.op === 'user.stateA')
  const stepB = Object.values(plan.stepStateKeys).find((entry) => entry.op === 'user.stateB')
  assert.notEqual(stepA.state.global_shared_name, stepB.state.global_shared_name)
  assert.equal(stepA.shared, undefined)
  assert.equal(stepB.shared, undefined)

  // Real catalog effects declaring the same private global_ca_state in one chain stay isolated
  const caPlan = compileDsl(
    'search synth, synth3d, render\ncellularAutomata().cellularAutomata3d().render3d().write(o0)\nrender(o0)',
    registry,
  )
  const ca2d = Object.values(caPlan.stepStateKeys).find((entry) => entry.op === 'synth.cellularAutomata')
  const ca3d = Object.values(caPlan.stepStateKeys).find((entry) => entry.op === 'synth3d.cellularAutomata3d')
  assert.ok(ca2d?.state?.global_ca_state && ca3d?.state?.global_ca_state)
  assert.notEqual(ca2d.state.global_ca_state, ca3d.state.global_ca_state)
})

test('a skipped step claims no private global scope of its own', () => {
  // `_skip: true` compiles but never runs, so it cannot look like the first live
  // claimant of `global_ca_state` and push the step that does run off the chain scope.
  const skipped = (body) => compileDsl(`search synth, synth3d, render\n${body}\nrender(o0)`, registry)
  const live = Object.values(skipped('cellularAutomata3d().render3d().write(o0)').stepStateKeys)
    .find((entry) => entry.op === 'synth3d.cellularAutomata3d')
  const withSkipped = skipped('cellularAutomata(_skip: true).cellularAutomata3d().render3d().write(o0)')
  assert.deepEqual(withSkipped.diagnostics, [])
  const neighbours = Object.values(withSkipped.stepStateKeys)
    .find((entry) => entry.op === 'synth3d.cellularAutomata3d')
  assert.equal(neighbours.state.global_ca_state, live.state.global_ca_state)

  // Without the emitter the reader still owns particle state on the chain scope.
  const reader = Object.values(skipped('noise().pointsEmit(_skip: true).pointsRender().write(o0)').stepStateKeys)
    .find((entry) => entry.op === 'render.pointsRender')
  const control = Object.values(skipped('noise().pointsRender().write(o0)').stepStateKeys)
    .find((entry) => entry.op === 'render.pointsRender')
  assert.equal(reader.state.global_xyz, control.state.global_xyz)
  assert.equal(reader.state.global_xyz, 'global_xyz_chain_0')
})

test('CpuRenderer isolates private per-step particle behavior state while sharing emitter global_xyz/vel/rgba', () => {
  const custom = new EffectRegistry()
  for (const effect of registry.list()) custom.register(effect)

  const emitter = new EffectDefinition({
    namespace: 'user',
    func: 'emit',
    kind: 'filter',
    iterated: true,
    params: {
      stateSize: { type: 'int', default: 2, min: 2, max: 16 },
      iterationCount: { type: 'int', default: 2, min: 0, max: 10 },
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
    passes: [{ name: 'emit', program: 'emit', inputs: { inputTex: 'inputTex', xyzTex: 'global_xyz' }, outputs: { fragColor: 'global_xyz' } }],
  })

  const behavior = new EffectDefinition({
    namespace: 'user',
    func: 'behave',
    kind: 'filter',
    iterated: true,
    params: {
      tag: { type: 'float', default: 0.25, min: 0, max: 1, uniform: 'tag' },
    },
    cooperatingGroups: [{
      group: 'particles',
      role: 'reader-writer',
      resources: { global_xyz: 'read-write', global_vel: 'read-write', global_rgba: 'read-write' },
    }],
    textures: {
      global_flow_base_color: {
        width: { param: 'stateSize', inherit: true, default: 2 },
        height: { param: 'stateSize', inherit: true, default: 2 },
        format: 'rgba16f',
      },
    },
    passes: [
      { name: 'store', program: 'store', inputs: { xyzTex: 'global_xyz', baseTex: 'global_flow_base_color' }, outputs: { fragColor: 'global_flow_base_color' } },
      { name: 'emitOut', program: 'emitOut', inputs: { xyzTex: 'global_xyz', baseTex: 'global_flow_base_color' }, outputs: { fragColor: 'outputTex' } },
    ],
  })

  custom.register(emitter)
  custom.register(behavior)
  assert.equal(isSharedParticleResource(behavior, 'global_xyz'), true)
  assert.equal(isSharedParticleResource(behavior, 'global_flow_base_color'), false)
  assert.equal(findCooperatingGroupResource(behavior, 'global_flow_base_color'), null)

  const observedPrivates = new Map()
  const observedSharedXyz = new Set()
  const customFactories = new Map(kernelFactories)
  customFactories.set('user/emit:emit', (bindings) => {
    observedSharedXyz.add(bindings.xyzTex)
    return (_ctx, out) => { out[0] = 0.5; out[1] = 0.5; out[2] = 0.5; out[3] = 1 }
  })
  customFactories.set('user/behave:store', (bindings) => {
    const tag = bindings.tag
    if (!observedPrivates.has(tag)) observedPrivates.set(tag, [])
    observedPrivates.get(tag).push(bindings.baseTex.data[0])
    return (_ctx, out) => { out[0] = tag; out[1] = 0; out[2] = 0; out[3] = 1 }
  })
  customFactories.set('user/behave:emitOut', (bindings) => {
    return (_ctx, out) => { out[0] = bindings.baseTex.data[0]; out[1] = 0; out[2] = 0; out[3] = 1 }
  })

  const renderer = new CpuRenderer({ registry: custom, kernelFactories: customFactories })
  const res = renderer.render(
    'search synth, user\nsolid().emit(stateSize: 2, iterationCount: 2).behave(_id: "b1", tag: 0.25).behave(_id: "b2", tag: 0.75).write(o0)\nrender(o0)',
    { width: 2, height: 2 },
  )
  // Iteration 0 sees 0, iteration 1 sees each behavior's OWN tag (never clobbered by the other behavior!)
  assert.deepEqual(observedPrivates.get(0.25), [0, 0.25])
  assert.deepEqual(observedPrivates.get(0.75), [0, 0.75])
  assert.equal(res.toRgba8()[0], 191)
})

test('admitted Portable v2 user and native 2.x definitions do not infer cooperating groups without cooperatingGroups', () => {
  const userV2NoGroups = new EffectDefinition({
    namespace: 'user',
    func: 'first',
    kind: 'filter',
    format: 'noisemaker-portable-effect',
    version: 2,
    loopRole: 'begin',
    textures: {
      global_accum: { width: '100%', height: '100%', format: 'rgba16f' },
      global_xyz: { width: 4, height: 4, format: 'rgba32f' },
    },
    passes: [
      { name: 'main', program: 'main', inputs: { a: 'global_accum', x: 'global_xyz' }, outputs: { fragColor: 'outputTex' } },
    ],
  })
  assert.equal(userV2NoGroups.format, 'noisemaker-portable-effect')
  assert.equal(userV2NoGroups.version, 2)
  assert.equal(findCooperatingGroupResource(userV2NoGroups, 'global_accum'), null)
  assert.equal(findCooperatingGroupResource(userV2NoGroups, 'global_xyz'), null)
  assert.equal(isSharedParticleResource(userV2NoGroups, 'global_xyz'), false)

  const userV2Explicit = new EffectDefinition({
    namespace: 'user',
    func: 'second',
    kind: 'filter',
    format: 'noisemaker-portable-effect',
    version: 2,
    cooperatingGroups: [
      { group: 'loop', role: 'writer', resources: { global_accum: 'write' } },
    ],
    textures: { global_accum: { width: '100%', height: '100%', format: 'rgba16f' } },
    passes: [
      { name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'global_accum' } },
    ],
  })
  assert.equal(findCooperatingGroupResource(userV2Explicit, 'global_accum')?.group, 'loop')
  assert.equal(findCooperatingGroupResource(userV2Explicit, 'global_xyz'), null)

  // Native 2.x points/render definitions carrying tiling/loopLevel/format and unrelated namespaces
  // never infer legacy groups without explicit cooperatingGroups.
  for (const spec of [
    { namespace: 'filter', func: 'customLoop', kind: 'filter', loopRole: 'begin', textures: { global_accum: {} }, passes: [{ name: 'm', program: 'm', inputs: {}, outputs: { fragColor: 'outputTex' } }] },
    { namespace: 'render', func: 'v2Loop', kind: 'filter', loopRole: 'begin', format: 'noisemaker-portable-effect', version: 2, textures: { global_accum: {} }, passes: [{ name: 'm', program: 'm', inputs: {}, outputs: { fragColor: 'outputTex' } }] },
    { namespace: 'points', func: 'v2Flow', kind: 'filter', tiling: 'none', tilingReason: 'shared particle buffers', textures: {}, passes: [{ name: 'm', program: 'm', inputs: { x: 'global_xyz' }, outputs: { fragColor: 'outputTex' } }] },
    { namespace: 'render', func: 'v2Render', kind: 'filter', loopLevel: 'noise', textures: {}, passes: [{ name: 'm', program: 'm', inputs: { x: 'global_xyz' }, outputs: { fragColor: 'outputTex' } }] },
  ]) {
    const def = new EffectDefinition(spec)
    assert.equal(findCooperatingGroupResource(def, 'global_accum'), null)
    assert.equal(findCooperatingGroupResource(def, 'global_xyz'), null)
  }

  // Pre-metadata built-ins in points/render keep legacy family inference.
  const preMetaFlow = registry.get('points', 'flow')
  const preMetaLoopBegin = registry.get('render', 'loopBegin')
  const preMetaMeshRender = registry.get('render', 'meshRender')
  assert.equal(findCooperatingGroupResource(preMetaFlow, 'global_xyz')?.group, 'particles')
  assert.equal(findCooperatingGroupResource(preMetaFlow, 'global_flow_base_color'), null)
  assert.equal(findCooperatingGroupResource(preMetaLoopBegin, 'global_accum')?.group, 'loop')
  assert.equal(findCooperatingGroupResource(preMetaMeshRender, 'global_mesh0_positions')?.group, 'mesh')
})
