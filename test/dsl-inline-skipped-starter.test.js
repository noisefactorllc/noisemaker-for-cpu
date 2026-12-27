import assert from 'node:assert/strict'
import test from 'node:test'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

const registry = createDefaultRegistry()
const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
const SEARCH = 'search synth, synth3d, mixer, render'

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

test('skipped inline starter bundles pass through unchanged in async renders', async () => {
  const body = 'noise3d(volumeSize: x16).solid(_skip: true).render3d().write(o0)'
  assert.equal(await pixels(body, 'renderAsync'), await pixels('noise3d(volumeSize: x16).render3d().write(o0)'))
})
