import assert from 'node:assert/strict'
import test from 'node:test'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

const registry = createDefaultRegistry()
const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
const SEARCH = 'search synth, synth3d, filter, mixer, render'

function compileProgram(body) {
  return compileDsl(`${SEARCH}\nseed 3\n${body}\nrender(o0)`, registry)
}

async function pixels(body, method = 'render') {
  const result = await renderer[method](`${SEARCH}\nseed 3\n${body}\nrender(o0)`, {
    width: 4,
    height: 4,
    scheduler: async () => {},
  })
  return Buffer.from(result.toRgba8()).toString('hex')
}

// A skipped inline starter never runs, so it must not start a fresh chain: the
// image or volume the chain arrived with stays available to later steps.
test('skipped inline volume generator keeps the incoming image', async () => {
  const body = 'noise().noise3d(volumeSize: x16, _skip: true).write(o0)'
  const plan = compileProgram(body)
  assert.deepEqual(plan.diagnostics, [])
  const skipped = plan.chains[0].steps[1]
  assert.equal(skipped.definition.id, 'synth3d/noise3d')
  assert.equal(skipped.inlineStarter, true)
  assert.equal(skipped._skip, true)
  assert.equal(await pixels(body), await pixels('noise().write(o0)'))

  const mixed = 'noise().noise3d(volumeSize: x16, _skip: true).blendMode(blendTex: noise()).write(o0)'
  const mixedPlan = compileProgram(mixed)
  assert.deepEqual(mixedPlan.diagnostics, [])
  assert.equal(mixedPlan.chains[0].steps[2].definition.id, 'mixer/blendMode')
  assert.equal(mixedPlan.chains[0].steps[2]._skip, undefined)
  assert.ok(renderer.render(`${SEARCH}\nseed 3\n${mixed}\nrender(o0)`, { width: 4, height: 4 }).surface.data.every(Number.isFinite))
})

test('skipped inline 2D starter keeps the incoming volume', async () => {
  const body = 'noise3d(volumeSize: x16).solid(_skip: true).render3d().write(o0)'
  const plan = compileProgram(body)
  assert.deepEqual(plan.diagnostics, [])
  const skipped = plan.chains[0].steps[1]
  assert.equal(skipped.definition.id, 'synth/solid')
  assert.equal(skipped.inlineStarter, true)
  assert.equal(skipped._skip, true)
  assert.equal(await pixels(body), await pixels('noise3d(volumeSize: x16).render3d().write(o0)'))
})

test('a non-skipped inline starter still clears the incompatible incoming input', () => {
  // 2D replacement of a volume chain: the volume no longer reaches render3d().
  assert.throws(
    () => compileProgram('noise3d(volumeSize: x16).solid(color: #00ff00).render3d().write(o0)'),
    (err) => err?.name === 'DslError' && /volume renderer render\/render3d requires a volume input/.test(err.message),
  )
  // 3D replacement of an image chain: the image no longer reaches write().
  assert.throws(
    () => compileProgram('noise().noise3d(volumeSize: x16).write(o0)'),
    (err) => err?.name === 'DslError' && /write\(surface\) requires a current image/.test(err.message),
  )
})

test('skipped generators at the chain head keep their existing behavior', async () => {
  const head = compileProgram('noise3d(volumeSize: 4, _skip: true).render3d().write(o0)')
  assert.deepEqual(head.diagnostics, [])
  assert.equal(head.chains[0].steps[0].inlineStarter, undefined)
  assert.equal(head.chains[0].steps[1].definition.id, 'render/render3d')

  const imageHead = compileProgram('noise(_skip: true).write(o0)')
  assert.deepEqual(imageHead.diagnostics, [])
  assert.equal(imageHead.chains[0].steps[0].inlineStarter, undefined)

  assert.equal(await pixels('noise3d(volumeSize: 4, _skip: true).render3d().write(o0)'),
    await pixels('noise3d(volumeSize: 4, _skip: true).render3d().write(o0)', 'renderAsync'))
})

// Isolation across nesting: a skipped starter inside a chain argument is
// dropped in place, so later steps of that inner chain still run and the outer
// chain keeps the image it arrived with.
test('a skipped starter nested in a chain argument is isolated to its own chain', async () => {
  const body = 'noise(seed: 1).blendMode(blendTex: noise(seed: 2).solid(_skip: true), mode: screen).write(o0)'
  const plan = compileProgram(body)
  assert.deepEqual(plan.diagnostics, [])
  const call = plan.chains[0].steps[1]
  assert.equal(call.definition.id, 'mixer/blendMode')
  const inner = call.inlineChains[0].chain.steps
  assert.equal(inner[1].definition.id, 'synth/solid')
  assert.equal(inner[1].inlineStarter, true)
  assert.equal(inner[1]._skip, true)
  // The skipped starter is not the chain head, so the inner chain's own image
  // is what it would have replaced; dropping it leaves that image intact.
  assert.equal(await pixels(body), await pixels('noise(seed: 1).blendMode(blendTex: noise(seed: 2), mode: screen).write(o0)'))

  // A step after the skipped starter in the same inner chain still runs.
  const later = 'noise(seed: 1).blendMode(blendTex: noise(seed: 2).solid(_skip: true).invert(), mode: screen).write(o0)'
  const laterPlan = compileProgram(later)
  assert.deepEqual(laterPlan.diagnostics, [])
  assert.equal(laterPlan.chains[0].steps[1].inlineChains[0].chain.steps[2].definition.id, 'filter/invert')
  // Dropping the skipped starter leaves noise(seed: 2) as the inner chain's
  // image, so invert() reads that image, not a starter's fresh surface.
  assert.equal(await pixels(later), await pixels('noise(seed: 1).blendMode(blendTex: noise(seed: 2).invert(), mode: screen).write(o0)'))
  assert.notEqual(await pixels(later), await pixels('noise(seed: 1).blendMode(blendTex: noise(seed: 2), mode: screen).write(o0)'))

  // The same at two levels of nesting: the outer image survives the inner
  // skip, and the inner survival reaches the render.
  const deep = 'noise(seed: 1).blendMode(blendTex: noise(seed: 2).blendMode(blendTex: noise(seed: 4).solid(_skip: true), mode: multiply), mode: screen).write(o0)'
  assert.deepEqual(compileProgram(deep).diagnostics, [])
  assert.equal(await pixels(deep), await pixels('noise(seed: 1).blendMode(blendTex: noise(seed: 2).blendMode(blendTex: noise(seed: 4), mode: multiply), mode: screen).write(o0)'))
  assert.notEqual(await pixels(deep), await pixels('noise(seed: 1).blendMode(blendTex: noise(seed: 2).blendMode(blendTex: solid(color: #ff0000), mode: multiply), mode: screen).write(o0)'))

  // The outer chain continues after the call, so skipping does not leak out.
  const outer = 'noise(seed: 1).blendMode(blendTex: noise(seed: 2).blendMode(_skip: true), mode: screen).invert().write(o0)'
  assert.equal(await pixels(outer), await pixels('noise(seed: 1).blendMode(blendTex: noise(seed: 2), mode: screen).invert().write(o0)'))
  // ...and the outer invert still runs: the skip did not drop it too.
  assert.notEqual(await pixels(outer), await pixels('noise(seed: 1).blendMode(blendTex: noise(seed: 2), mode: screen).write(o0)'))
})

// Only the last `_skip:` keyword is read, so a trailing `_skip: false` un-skips
// the starter (it runs and replaces the incoming input) and a trailing
// `_skip: true` keeps it dropped.
test('duplicate _skip keywords decide the skipped starter by their last value', async () => {
  // A 3D starter that ends up running leaves write() without an image.
  assert.throws(
    () => compileProgram('noise().noise3d(volumeSize: x16, _skip: true, _skip: false).write(o0)'),
    (err) => err?.name === 'DslError' && /write\(surface\) requires a current image/.test(err.message),
  )

  const runs = 'noise3d(volumeSize: x16).noise3d(volumeSize: x16, _skip: true, _skip: false).render3d().write(o0)'
  const plain = 'noise3d(volumeSize: x16).noise3d(volumeSize: x16).render3d().write(o0)'
  const runsPlan = compileProgram(runs)
  assert.deepEqual(runsPlan.diagnostics, [])
  assert.equal(runsPlan.chains[0].steps[1].inlineStarter, true)
  assert.equal(runsPlan.chains[0].steps[1]._skip, undefined)
  assert.equal(await pixels(runs), await pixels(plain))

  const skipped = 'noise3d(volumeSize: x16).noise3d(volumeSize: x16, _skip: false, _skip: true).render3d().write(o0)'
  const kept = 'noise3d(volumeSize: x16).render3d().write(o0)'
  assert.equal(compileProgram(skipped).chains[0].steps[1]._skip, true)
  assert.equal(await pixels(skipped), await pixels(kept))
  assert.equal(await pixels(skipped, 'renderAsync'), await pixels(kept, 'renderAsync'))
})

test('skipped inline starter bundles pass through unchanged in async renders', async () => {
  const body = 'noise3d(volumeSize: x16).solid(_skip: true).render3d().write(o0)'
  assert.equal(await pixels(body, 'renderAsync'), await pixels('noise3d(volumeSize: x16).render3d().write(o0)'))
})
