import assert from 'node:assert/strict'
import test from 'node:test'
import { CpuRenderer, createDefaultRegistry, kernelFactories, kernels } from '../src/index.js'
import { externalInputsForCase } from '../scripts/parity/reactive-fixtures.js'

function createRenderer() {
  return new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
}

test('meshRender inside loopBegin/loopEnd renders without crashing in sync and async modes', async () => {
  const renderer = createRenderer()
  const dsl = 'search render, synth\nsolid().loopBegin(iterationCount: 2).meshRender().loopEnd().write(o0)\nrender(o0)'

  const syncRes = renderer.render(dsl, { width: 16, height: 16, seed: 1, time: 0.25 })
  const asyncRes = await renderer.renderAsync(dsl, { width: 16, height: 16, seed: 1, time: 0.25 })

  assert.equal(syncRes.surface.width, 16)
  assert.equal(syncRes.surface.height, 16)
  assert.deepEqual(asyncRes.surface.data, syncRes.surface.data)
})

test('meshRender inside a single-iteration loop forwards externalInputs and matches direct meshRender output', async () => {
  const renderer = createRenderer()
  const externalInputs = externalInputsForCase('render/meshRender')
  const options = { width: 24, height: 24, seed: 1, time: 0.25, externalInputs }

  const direct = renderer.render(
    'search render\nmeshLoader().meshRender().write(o0)\nrender(o0)',
    options,
  )
  const loopedDsl = 'search render\nmeshLoader().loopBegin(iterationCount: 1).meshRender().loopEnd().write(o0)\nrender(o0)'
  const loopedSync = renderer.render(loopedDsl, options)
  const loopedAsync = await renderer.renderAsync(loopedDsl, options)

  assert.deepEqual(loopedSync.surface.data, direct.surface.data)
  assert.deepEqual(loopedAsync.surface.data, direct.surface.data)
  const withoutMesh = renderer.render(loopedDsl, { width: 24, height: 24, seed: 1, time: 0.25 })
  assert.notDeepEqual(loopedSync.surface.data, withoutMesh.surface.data, 'externalInputs mesh must affect looped meshRender output')
  // Verify the mesh actually rasterized onto the background (more than a single uniform clear color).
  const distinct = new Set()
  for (let i = 0; i < loopedSync.surface.data.length; i += 4) {
    distinct.add(`${loopedSync.surface.data[i].toFixed(3)},${loopedSync.surface.data[i + 1].toFixed(3)},${loopedSync.surface.data[i + 2].toFixed(3)}`)
  }
  assert.ok(distinct.size >= 2, `expected rasterized mesh pixels over background, got ${distinct.size} unique colors`)
})

test('multi-iteration meshRender loop succeeds identically in sync and async with externalInputs', async () => {
  const renderer = createRenderer()
  const externalInputs = externalInputsForCase('render/meshRender')
  const dsl = 'search render\nmeshLoader().loopBegin(iterationCount: 2).meshRender().loopEnd().write(o0)\nrender(o0)'
  const options = { width: 16, height: 16, seed: 1, time: 0.5, externalInputs }

  const syncRes = renderer.render(dsl, options)
  const asyncRes = await renderer.renderAsync(dsl, options)

  assert.equal(syncRes.surface.width, 16)
  assert.equal(syncRes.surface.height, 16)
  assert.deepEqual(asyncRes.surface.data, syncRes.surface.data)
})
