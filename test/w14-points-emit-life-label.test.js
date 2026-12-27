// W14: a labelled pointsEmit keeps its particle-state ownership through
// points/life and into pointsRender, for the shipped seed-7 particle program.
// Control: the same program without `_id`.
import assert from 'node:assert/strict'
import test from 'node:test'

import { CpuRenderer, compileDsl, createDefaultRegistry, kernelFactories, kernels } from '../src/index.js'

const registry = createDefaultRegistry()

const program = (emitArgs) => [
  'search synth, points, render',
  'seed 7',
  `noise().pointsEmit(${emitArgs}).life().pointsRender().write(o0)`,
  'render(o0)',
  '',
].join('\n')

const labelled = program('_id: "emit"')
const control = program('')

test('a labelled pointsEmit binds through life() into pointsRender() with id_emit keys', () => {
  const keyed = compileDsl(labelled, registry)
  const plain = compileDsl(control, registry)
  assert.deepEqual(keyed.diagnostics, [])
  assert.deepEqual(plain.diagnostics, [])
  assert.equal(keyed.ast.seed?.value, 7)

  const ops = (plan) => plan.chains.flatMap((c) => c.steps).filter((s) => s.definition)
    .map((s) => plan.stepStateKeys[s.stepIndex]?.op)
  const expected = ['synth.noise', 'render.pointsEmit', 'points.life', 'render.pointsRender']
  assert.deepEqual(ops(keyed), expected)
  assert.deepEqual(ops(plain), expected)

  const emit = keyed.stepStateKeys[1]
  const life = keyed.stepStateKeys[2]
  const render = keyed.stepStateKeys[3]
  assert.equal(emit.key, 'id_emit@render.pointsEmit')
  assert.equal(life.key, 'node_2')
  assert.equal(render.key, 'node_3')
  assert.equal(plain.stepStateKeys[1].key, 'node_1')

  // Emitter owns xyz/vel/rgba under the label; the control owns the same
  // channels under its positional key.
  assert.deepEqual(emit.state, {
    global_xyz: 'global_xyz_id_emit@render.pointsEmit',
    global_vel: 'global_vel_id_emit@render.pointsEmit',
    global_rgba: 'global_rgba_id_emit@render.pointsEmit',
  })
  assert.equal(plain.stepStateKeys[1].state.global_xyz, 'global_xyz_chain_0_node_1')
  assert.equal(plain.stepStateKeys[1].state.global_vel, 'global_vel_chain_0_node_1')
  assert.equal(plain.stepStateKeys[1].state.global_rgba, 'global_rgba_chain_0_node_1')

  // life() reads and rewrites all three emitter channels.
  assert.deepEqual(Object.keys(life.shared).sort(), ['global_rgba', 'global_vel', 'global_xyz'])
  for (const chan of ['global_xyz', 'global_vel', 'global_rgba']) {
    assert.equal(life.shared[chan].role, 'reader-writer')
    assert.equal(life.shared[chan].key, emit.state[chan])
    assert.equal(life.shared[chan].ownerKey, 'id_emit@render.pointsEmit')
    assert.equal(life.shared[chan].ownerIdentity, 'emit')
  }

  // pointsRender deposits from xyz and rgba only — never velocity.
  assert.deepEqual(Object.keys(render.shared).sort(), ['global_rgba', 'global_xyz'])
  assert.equal(render.shared.global_xyz.key, emit.state.global_xyz)
  assert.equal(render.shared.global_rgba.key, emit.state.global_rgba)
  assert.equal(render.shared.global_vel, undefined)

  // life data, base color and the render trail stay chain-scoped, unscoped by the label.
  assert.deepEqual(life.state, {
    global_life_data: 'global_life_data_chain_0',
    global_life_base_color: 'global_life_base_color_chain_0',
  })
  assert.deepEqual(render.state, { global_points_trail: 'global_points_trail_chain_0' })
  assert.deepEqual(keyed.elementKeys.emit.state, emit.state)
})

// The label scopes state keys; it must not touch what the CPU reference actually
// computes. With every seed written explicitly (a `seed` directive would key seed
// inheritance by element key, which is a separate, intended effect), the labelled
// program must render the same bytes as the unlabelled one, over non-empty output.
test('the label scopes keys without changing CPU-rendered bytes', () => {
  const CONF = 'seed: 5, stateSize: 64, iterationCount: 4'
  const body = (id) => [
    'search synth, points, render',
    `noise(seed: 3).pointsEmit(${CONF}${id}).life().pointsRender().write(o0)`,
    'render(o0)',
    '',
  ].join('\n')
  const renderBytes = (source) => {
    const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
    const result = renderer.render(source, { width: 16, height: 16, time: 0.25, seed: 1, oneShot: 'initial' })
    return { width: result.width, height: result.height, data: Float32Array.from(result.surface.data) }
  }

  const plain = renderBytes(body(''))
  const labelledBytes = renderBytes(body(', _id: "emit"'))
  assert.equal(plain.width, 16)
  assert.equal(labelledBytes.height, 16)
  assert.equal(plain.data.length, 16 * 16 * 4)
  assert.ok(plain.data.every(Number.isFinite), 'unlabelled render is finite')
  assert.ok(labelledBytes.data.every(Number.isFinite), 'labelled render is finite')
  // The particle pass ran: some pixel carries a non-zero channel.
  let lit = 0
  for (let index = 0; index < labelledBytes.data.length; index += 4) {
    if (labelledBytes.data[index] || labelledBytes.data[index + 1] || labelledBytes.data[index + 2]) lit += 1
  }
  assert.ok(lit > 0, 'the labelled points chain deposits pixels')
  assert.deepEqual(labelledBytes.data, plain.data)
})
