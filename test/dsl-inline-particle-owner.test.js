import assert from 'node:assert/strict'
import test from 'node:test'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

const registry = createDefaultRegistry()

const program = (body) => [
  'search synth, points, render',
  body,
  'render(o0)',
].join('\n')

const DIRECT = program(
  'noise(seed: 2).pointsEmit(_id: "emit", stateSize: x64).pointsRender().write(o0)',
)
const INLINE_SOLID = program(
  'noise(seed: 2).pointsEmit(_id: "emit", stateSize: x64).solid(color: #00ff00).pointsRender().write(o0)',
)
// `_skip: true` marks a starter that compiles but never runs: it must not reset
// the particle owner the chain inherited from the emitter above it.
const SKIPPED_SOLID = program(
  'noise(seed: 2).pointsEmit(_id: "emit", stateSize: x64).solid(_skip: true).pointsRender().write(o0)',
)
const UNLABELLED_CONTROL = program(
  'noise(seed: 2).pointsEmit(stateSize: x64).pointsRender().write(o0)',
)
const UNLABELLED_SKIPPED = program(
  'noise(seed: 2).pointsEmit(stateSize: x64).solid(_skip: true).pointsRender().write(o0)',
)

const EMIT_KEY = 'id_emit@render.pointsEmit'

const stepsOf = (plan) => Object.values(plan.stepStateKeys)
const findStep = (plan, op) => {
  const step = stepsOf(plan).find((s) => s.op === op)
  assert.ok(step, `${op} is present`)
  return step
}
const stepsAfterInlineReplacement = (plan) => {
  const steps = stepsOf(plan)
  const at = steps.findIndex((s) => s.op === 'synth.solid')
  assert.ok(at > 0, 'the inline solid replacement is present')
  return steps.slice(at + 1)
}
const particleBindings = (plan) =>
  stepsOf(plan).flatMap((s) => Object.values(s.shared ?? {}).filter((b) => b.group === 'particles'))

const direct = compileDsl(DIRECT, registry)
const replaced = compileDsl(INLINE_SOLID, registry)

test('direct pointsRender shares the pointsEmit emitter as its particle owner', () => {
  assert.deepEqual(direct.diagnostics, [])
  const steps = stepsOf(direct)
  const emit = findStep(direct, 'render.pointsEmit')
  const render = findStep(direct, 'render.pointsRender')
  assert.equal(steps.length, 3, 'noise, pointsEmit, pointsRender (write records no state)')
  assert.equal(emit.key, EMIT_KEY)
  // The emitter holds the particle resources under its own element key.
  assert.equal(emit.state.global_xyz, `global_xyz_${EMIT_KEY}`)
  assert.equal(emit.state.global_vel, `global_vel_${EMIT_KEY}`)
  assert.equal(emit.state.global_rgba, `global_rgba_${EMIT_KEY}`)
  // The renderer owns no particle state of its own: it reads the emitter's textures.
  assert.deepEqual(Object.keys(render.state ?? {}).filter((name) => name.startsWith('global_') && name !== 'global_points_trail'), [])
  assert.equal(render.shared.global_xyz.role, 'reader')
  assert.equal(render.shared.global_xyz.ownerOp, 'render.pointsEmit')
  assert.equal(render.shared.global_xyz.ownerIdentity, 'emit')
  assert.equal(render.shared.global_xyz.ownerKey, EMIT_KEY)
  assert.equal(render.shared.global_xyz.key, `global_xyz_${EMIT_KEY}`)
  assert.equal(render.shared.global_rgba.key, `global_rgba_${EMIT_KEY}`)
})

test('inline solid replacement drops the inherited particle owner per engine pre.47', () => {
  assert.deepEqual(replaced.diagnostics, [])
  const solid = findStep(replaced, 'synth.solid')
  const render = findStep(replaced, 'render.pointsRender')
  // The replacing starter is an inline chain head with no particle resources.
  assert.equal(solid.shared, undefined)
  assert.equal(solid.state, undefined)
  // No stale owner survives the inline replacement: the renderer opens its own scope.
  assert.equal(render.shared, undefined)
  assert.equal(render.state.global_xyz, 'global_xyz_chain_0')
  assert.equal(render.state.global_rgba, 'global_rgba_chain_0')
})

test('global_xyz_id_emit does not leak past the inline replacement', () => {
  const downstream = stepsAfterInlineReplacement(replaced)
  const leaked = downstream
    .flatMap((s) => [...Object.values(s.state ?? {}), ...Object.values(s.shared ?? {}).map((b) => b.key)])
    .filter((key) => key === `global_xyz_${EMIT_KEY}`)
  assert.deepEqual(leaked, [])
  // Positive control: the direct render does bind that exact key.
  assert.equal(
    particleBindings(direct).some((b) => b.key === `global_xyz_${EMIT_KEY}`),
    true,
  )
})

test('a skipped labelled emitter owner survives solid(_skip: true) like the no-solid control', () => {
  const control = compileDsl(DIRECT, registry)
  const skipped = compileDsl(SKIPPED_SOLID, registry)
  assert.deepEqual(skipped.diagnostics, [])
  const solid = findStep(skipped, 'synth.solid')
  assert.equal(solid.shared, undefined, 'the skipped starter owns nothing')
  assert.equal(solid.state, undefined)
  // The skipped starter never runs, so the emitter above it still owns the particles.
  const controlRender = findStep(control, 'render.pointsRender')
  const skippedRender = findStep(skipped, 'render.pointsRender')
  assert.equal(skippedRender.shared.global_xyz.ownerIdentity, 'emit')
  assert.equal(skippedRender.shared.global_xyz.ownerKey, EMIT_KEY)
  assert.equal(skippedRender.shared.global_xyz.key, `global_xyz_${EMIT_KEY}`)
  assert.deepEqual(skippedRender.shared, controlRender.shared)
})

test('a skipped unlabelled emitter owner survives solid(_skip: true) like the no-solid control', () => {
  const control = compileDsl(UNLABELLED_CONTROL, registry)
  const skipped = compileDsl(UNLABELLED_SKIPPED, registry)
  assert.deepEqual(skipped.diagnostics, [])
  const controlEmit = findStep(control, 'render.pointsEmit')
  const controlRender = findStep(control, 'render.pointsRender')
  const skippedRender = findStep(skipped, 'render.pointsRender')
  // An unlabelled emitter owns a chain-scoped pipeline keyed by its node index.
  assert.equal(controlRender.shared.global_xyz.key, controlEmit.state.global_xyz)
  assert.equal(skippedRender.shared.global_xyz.ownerOp, 'render.pointsEmit')
  assert.equal(skippedRender.shared.global_xyz.ownerIdentity, null)
  assert.equal(skippedRender.shared.global_xyz.key, controlRender.shared.global_xyz.key)
  assert.deepEqual(skippedRender.shared, controlRender.shared)
})

test('both programs render on the CPU reference and the replacement changes the pixels', () => {
  const renderer = new CpuRenderer({ registry, kernelFactories })
  const a = renderer.render(DIRECT, { width: 8, height: 8 })
  const b = renderer.render(INLINE_SOLID, { width: 8, height: 8 })
  assert.equal(a.width, 8)
  assert.equal(a.height, 8)
  assert.equal(b.width, 8)
  assert.equal(b.height, 8)
  assert.notDeepEqual([...a.toRgba8()], [...b.toRgba8()])
})

test('a skipped emitter alone leaves the renderer its own chain-scoped particles', () => {
  const noEmitter = compileDsl(program('noise(seed: 2).pointsRender().write(o0)'), registry)
  const render = findStep(noEmitter, 'render.pointsRender')
  assert.equal(render.shared, undefined)
  assert.equal(render.state.global_xyz, 'global_xyz_chain_0')

  const renderer = new CpuRenderer({ registry, kernelFactories })
  const pixels = (body) => [...renderer.render(program(body), { width: 16, height: 16 }).toRgba8()]
  const plain = pixels('noise(seed: 2).pointsRender().write(o0)')
  // A skipped emitter allocates nothing, so the render must be unchanged.
  assert.deepEqual(pixels('noise(seed: 2).pointsEmit(_id: "e", stateSize: x512, _skip: true).pointsRender().write(o0)'), plain)
  assert.deepEqual(pixels('noise(seed: 2).pointsEmit(stateSize: x512, _skip: true).pointsRender().write(o0)'), plain)
})

test('a skipped emitter after a live one does not take over the live pipeline', () => {
  const renderer = new CpuRenderer({ registry, kernelFactories })
  const pixels = (body) => [...renderer.render(program(body), { width: 16, height: 16 }).toRgba8()]
  const live = pixels('noise(seed: 2).pointsEmit(_id: "a", stateSize: x256).pointsRender().write(o0)')
  // A larger stateSize on the skipped emitter must not resize the live buffers.
  assert.deepEqual(
    pixels('noise(seed: 2).pointsEmit(_id: "a", stateSize: x256).pointsEmit(_id: "b", stateSize: x1024, _skip: true).pointsRender().write(o0)'),
    live,
  )
  assert.deepEqual(
    pixels('noise(seed: 2).pointsEmit(_id: "a", stateSize: x256).pointsEmit(stateSize: x1024, _skip: true).pointsRender().write(o0)'),
    live,
  )
  // Positive control: the same emitter without _skip does change the render.
  assert.notDeepEqual(
    pixels('noise(seed: 2).pointsEmit(_id: "a", stateSize: x256).pointsEmit(_id: "b", stateSize: x1024).pointsRender().write(o0)'),
    live,
  )
})

test('an emitter keyed after an inline replacement owns its particles for the renderer', () => {
  const plan = compileDsl(program(
    'noise(seed: 2).solid().pointsEmit(_id: "emit3", stateSize: x64).pointsRender().write(o0)',
  ), registry)
  assert.deepEqual(plan.diagnostics, [])
  const emit3 = findStep(plan, 'render.pointsEmit')
  const render = findStep(plan, 'render.pointsRender')
  assert.equal(emit3.key, 'id_emit3@render.pointsEmit')
  assert.equal(emit3.state.global_xyz, 'global_xyz_id_emit3@render.pointsEmit')
  assert.equal(render.shared.global_xyz.ownerIdentity, 'emit3')
  assert.equal(render.shared.global_xyz.key, 'global_xyz_id_emit3@render.pointsEmit')
})
