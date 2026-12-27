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

// Live incoming image built by something other than the first call, so the
// omission cannot be explained by the chain head alone.
const LIVE = 'noise().blendMode(blendTex: noise())'

test('skipped inline volume generator keeps the live input without a transition', async () => {
  const body = 'noise().noise3d(volumeSize: x16, _skip: true).write(o0)'
  const plan = compileProgram(body)
  assert.deepEqual(plan.diagnostics, [])
  const skipped = plan.chains[0].steps[1]
  assert.equal(skipped.definition.id, 'synth3d/noise3d')
  assert.equal(skipped.inlineStarter, true)
  assert.equal(skipped._skip, true)
  assert.equal(await pixels(body), await pixels('noise().write(o0)'))
  assert.equal(await pixels(body, 'renderAsync'), await pixels('noise().write(o0)'))

  // The kept input is still visible to a later 2D step, unchanged.
  const continued = `${LIVE}.noise3d(volumeSize: x16, _skip: true).blendMode(blendTex: noise()).write(o0)`
  const continuedPlan = compileProgram(continued)
  assert.deepEqual(continuedPlan.diagnostics, [])
  assert.equal(continuedPlan.chains[0].steps[2]._skip, true)
  assert.equal(continuedPlan.chains[0].steps[3].definition.id, 'mixer/blendMode')
  assert.equal(await pixels(continued), await pixels(`${LIVE}.blendMode(blendTex: noise()).write(o0)`))
})

test('skipped inline 2D starter keeps the live volume without a transition', async () => {
  const body = 'noise3d(volumeSize: x16).solid(_skip: true).render3d().write(o0)'
  const plan = compileProgram(body)
  assert.deepEqual(plan.diagnostics, [])
  const skipped = plan.chains[0].steps[1]
  assert.equal(skipped.definition.id, 'synth/solid')
  assert.equal(skipped.inlineStarter, true)
  assert.equal(skipped._skip, true)
  const omitted = 'noise3d(volumeSize: x16).render3d().write(o0)'
  assert.equal(await pixels(body), await pixels(omitted))
  assert.equal(await pixels(body, 'renderAsync'), await pixels(omitted))
})

test('a skipped inline starter does not run: its own parameters never apply', async () => {
  const body = 'noise().solid(color: #ff0000, _skip: true).write(o0)'
  const plan = compileProgram(body)
  assert.deepEqual(plan.diagnostics, [])
  assert.equal(plan.chains[0].steps[1]._skip, true)
  assert.equal(await pixels(body), await pixels('noise().write(o0)'))
  // Same starter without _skip replaces the image, so the omission is not a
  // coincidence of the two bodies rendering alike.
  assert.notEqual(await pixels('noise().solid(color: #ff0000).write(o0)'), await pixels('noise().write(o0)'))
})

test('_skip: false inline 2D starter behaves as an unskipped starter', async () => {
  const body = 'noise().solid(color: #ff0000, _skip: false).write(o0)'
  const plan = compileProgram(body)
  assert.deepEqual(plan.diagnostics, [])
  const step = plan.chains[0].steps[1]
  assert.equal(step.definition.id, 'synth/solid')
  assert.equal(step.inlineStarter, true)
  assert.equal(step._skip, undefined)
  assert.equal(await pixels(body), await pixels('noise().solid(color: #ff0000).write(o0)'))
  assert.notEqual(await pixels(body), await pixels('noise().write(o0)'))
})

test('_skip: false inline volume generator behaves as an unskipped starter', async () => {
  // An unskipped inline volume generator clears the image, so write() has none.
  assert.throws(
    () => compileProgram('noise().noise3d(volumeSize: x16, _skip: false).write(o0)'),
    (err) => err?.name === 'DslError' && /write\(surface\) requires a current image/.test(err.message),
  )
  const body = 'noise3d(volumeSize: x16).noise3d(volumeSize: x16, _skip: false).render3d().write(o0)'
  const plan = compileProgram(body)
  assert.deepEqual(plan.diagnostics, [])
  const step = plan.chains[0].steps[1]
  assert.equal(step.definition.id, 'synth3d/noise3d')
  assert.equal(step.inlineStarter, true)
  assert.equal(step._skip, undefined)
  assert.equal(await pixels(body), await pixels('noise3d(volumeSize: x16).noise3d(volumeSize: x16).render3d().write(o0)'))
  // Not the omission result: the volume is replaced, not carried through.
  assert.notEqual(await pixels(body), await pixels('noise3d(volumeSize: x16).render3d().write(o0)'))
})
