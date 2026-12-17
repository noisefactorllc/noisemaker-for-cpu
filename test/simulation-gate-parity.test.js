import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CpuRenderer, Surface, createDefaultRegistry, kernelFactories } from '../src/index.js'
import { readPng } from '../src/node/png.js'
import { compareRgba8 } from '../scripts/parity/lib.js'
import { runSummary } from '../scripts/parity/summary.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const records = JSON.parse(readFileSync(resolve(root, 'scripts/parity/capture-records.json'), 'utf8'))

// Each gate golden below is a non-uniform M4/Metal authority capture of its fixture.
// A uniform golden cannot detect a wrong simulation, so each case also checks that a
// one-step run of the same chain fails the ±2 contract. The cellular chains step
// through iterationCount; reactionDiffusion steps through its own `iterations` pass
// repeat, and the CPU clamps its iterationCount to one frame.
const CASES = [
  ['synth/cellularAutomata', (dsl) => dsl.replace('cellularAutomata(seed: 1, ', 'cellularAutomata(seed: 1, iterationCount: 1, ')],
  ['synth/mnca', (dsl) => dsl.replace('mnca(seed: 1, ', 'mnca(seed: 1, iterationCount: 1, ')],
  ['synth/reactionDiffusion', (dsl) => dsl.replace('reactionDiffusion(seed: 1, ', 'reactionDiffusion(seed: 1, iterations: 1, ')],
  // Particle chains step through their pointsEmit group's iterationCount.
  ...['points/physical', 'render/pointsEmit', 'render/pointsRender', 'points/flow', 'points/physarum', 'render/pointsBillboardRender']
    .map((id) => [id, (dsl) => dsl.replace('pointsEmit(seed: 0, ', 'pointsEmit(seed: 0, iterationCount: 1, ')]),
]

function distinctRgba(bytes) {
  const values = new Set()
  for (let index = 0; index < bytes.length; index += 4) values.add(bytes.slice(index, index + 4).join(','))
  return values.size
}

for (const [id, oneStep] of CASES) {
  test(`${id} gate golden is a non-uniform authority capture that one step cannot reach`, async () => {
    const name = id.replace('/', '__')
    const fixture = readFileSync(resolve(root, `parity/upstream-defaults/${name}.dsl`), 'utf8')
    const key = `defaults/${name}.golden.png`
    const golden = await readPng(resolve(root, 'parity/goldens', key))
    assert.equal(golden.width, 8)
    assert.equal(golden.height, 8)
    // The pinned 8x8 reactionDiffusion output is black at both step counts.
    // Keep its exact gate and distinguish the iterations at 16x16.
    const reaction = id === 'synth/reactionDiffusion'
    const control = reaction
      ? await readPng(resolve(root, 'test/fixtures/authority/reactionDiffusion-16x16-m4.png'))
      : golden
    if (reaction) {
      assert.deepEqual([control.width, control.height], [16, 16])
      assert.equal(createHash('sha256').update(control.data).digest('hex'), '0f1c3b2336eb533323c0c593de48b44de679cbf2222abd8df41177c9a02d06a6')
    }
    assert.ok(distinctRgba(control.data) >= 2, `${key} holds one RGBA value`)
    const record = records[key]?.captureRecord
    const fixedStep = ['points/physical', 'render/pointsEmit', 'render/pointsRender', 'render/pointsBillboardRender'].includes(id)
    assert.equal(record.sourceRevision, '0bd35aa1adf866a17d22f4cbff1a3d0597625f7c', key)
    assert.equal(record.frames, id === 'synth/reactionDiffusion' ? 1 : 60)
    if (record.frames > 1) assert.equal(record.frameTimes, 'wrap01(time - (frames - 1 - i) / 600)')
    const previous = record.replaces.captureRecord
    assert.equal(previous.sourceRevision, fixedStep ? '74aae7c5dd3a641a74131651a82104897d57e2dc' : '50d8877f11a9870994274e0213eebb9b06729733', key)
    assert.equal(previous.replaces.captureRecord.sourceRevision, '6cb1a3c3e21010db956d41e7a6d57a02b0be1e7d', key)
    assert.equal(record.fixtureSha256, createHash('sha256').update(fixture.replace(/\r\n/g, '\n')).digest('hex'), key)

    const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
    const blank = new Surface(8, 8)
    blank.format = 'rgba16f'
    const options = { width: 8, height: 8, seed: 1, time: 0.25, oneShot: 'initial', externalTextures: { imageTex: blank, textTex: blank } }
    const stepped = oneStep(fixture)
    assert.notEqual(stepped, fixture)
    if (reaction) {
      assert.deepEqual([...renderer.render(fixture, options).toRgba8()], [...golden.data])
      options.width = options.height = 16
    }
    assert.equal(compareRgba8(renderer.render(fixture, options).toRgba8(), control.data, 2).pass, true)
    assert.equal(compareRgba8(renderer.render(stepped, options).toRgba8(), control.data, 2).pass, false)
  })
}

test('points/hydraulic gate golden is a non-uniform 60-frame authority capture, a reviewed NEAR that one step cannot reach', async () => {
  const fixture = readFileSync(resolve(root, 'parity/upstream-defaults/points__hydraulic.dsl'), 'utf8')
  const key = 'defaults/points__hydraulic.golden.png'
  const golden = await readPng(resolve(root, 'parity/goldens', key))
  assert.equal(golden.width, 8)
  assert.equal(golden.height, 8)
  assert.ok(distinctRgba(golden.data) >= 2, `${key} holds one RGBA value`)
  const record = records[key]?.captureRecord
  assert.equal(record?.sourceRevision, '0bd35aa1adf866a17d22f4cbff1a3d0597625f7c')
  assert.equal(record.replaces.captureRecord.sourceRevision, '50d8877f11a9870994274e0213eebb9b06729733')
  assert.equal(record.replaces.captureRecord.replaces.captureRecord.sourceRevision, '6cb1a3c3e21010db956d41e7a6d57a02b0be1e7d')
  assert.equal(record.fixtureSha256, createHash('sha256').update(fixture.replace(/\r\n/g, '\n')).digest('hex'))
  assert.equal(record.frames, 60)
  assert.equal(record.surface.presented, 'global_o0_read')

  const result = await runSummary({ requested: ['points/hydraulic'] })
  assert.deepEqual([result.summary.executed, result.summary.near, result.summary.fail], [1, 1, 0])
  assert.equal(result.rendered[0].near.accepted, true)

  const blank = new Surface(8, 8)
  blank.format = 'rgba16f'
  const stepped = fixture.replace('pointsEmit(seed: 0)', 'pointsEmit(seed: 0, iterationCount: 1)')
  assert.notEqual(stepped, fixture)
  const one = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories }).render(stepped, {
    width: 8, height: 8, seed: 1, time: 0.25, oneShot: 'initial', externalTextures: { imageTex: blank, textTex: blank },
  }).toRgba8()
  assert.equal(compareRgba8(one, golden.data, 2).pass, false)
})

for (const id of ['points/dla', 'points/flock']) {
  const exact = id === 'points/dla'
  test(`${id} matches its non-uniform gate golden ${exact ? 'exactly' : 'by visual review'}`, async () => {
    const { reviewedNearComparison, NEAR_AUTHORITY_REVISION } = await import('../scripts/parity/near.js')
    const name = id.replace('/', '__')
    const fixture = readFileSync(resolve(root, `parity/upstream-defaults/${name}.dsl`), 'utf8')
    const key = `defaults/${name}.golden.png`
    const golden = await readPng(resolve(root, 'parity/goldens', key))
    assert.ok(distinctRgba(golden.data) >= 2, `${key} holds one RGBA value`)

    const result = await runSummary({ requested: [id] })
    assert.deepEqual([result.summary.executed, result.summary.exact, result.summary.strict, result.summary.near, result.summary.fail],
      exact ? [1, 1, 0, 0, 0] : [1, 0, 0, 1, 0])
    const review = result.rendered[0].near
    if (exact) {
      assert.equal(review, undefined)
    } else {
      assert.equal(review.accepted, true)
      assert.match(review.mechanism, /operator 2026-10-17/)
      assert.equal(review.review.size, 128)
    }

    const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
    const blank = new Surface(8, 8)
    blank.format = 'rgba16f'
    const options = { width: 8, height: 8, seed: 1, time: 0.25, oneShot: 'initial', externalTextures: { imageTex: blank, textTex: blank } }
    const stepped = fixture.replace('pointsEmit(seed: 0, ', 'pointsEmit(seed: 0, iterationCount: 1, ')
    assert.notEqual(stepped, fixture)
    const one = renderer.render(stepped, options).toRgba8()
    assert.equal(compareRgba8(one, golden.data, 2).pass, false)
    const reference = { ...result.rendered[0].reference }
    assert.equal(await reviewedNearComparison({ id, actual: one, source: stepped, meta: { size: 8, time: 0.25, seed: 1, tolerance: 2 }, reference, authorityRevision: NEAR_AUTHORITY_REVISION }), null)

    // The reviewed 128x128 candidate is reproducible from this source.
    const reviewBlank = new Surface(128, 128)
    reviewBlank.format = 'rgba16f'
    const large = renderer.render(fixture, { ...options, width: 128, height: 128, externalTextures: { imageTex: reviewBlank, textTex: reviewBlank } }).toRgba8()
    const candidateHash = exact ? '832f3026e6817862f7e2869ebad9d8fed42658a4c1577ddf7716668e1bc3f727' : review.review.candidate.rawSha256
    assert.equal(createHash('sha256').update(large).digest('hex'), candidateHash)
  })
}

// points/life keeps its 256x256 agent state, so one CPU frame of its fixture takes
// minutes. The parity summary grades its strict pass; this test checks the golden, its
// capture record and the one-step control, which runs in seconds.
test('points/life gate golden is a non-uniform 60-frame authority capture that one step cannot reach', async () => {
  const fixture = readFileSync(resolve(root, 'parity/upstream-defaults/points__life.dsl'), 'utf8')
  const key = 'defaults/points__life.golden.png'
  const golden = await readPng(resolve(root, 'parity/goldens', key))
  assert.ok(distinctRgba(golden.data) >= 2, `${key} holds one RGBA value`)
  const record = records[key]?.captureRecord
  assert.equal(record?.fixtureSha256, createHash('sha256').update(fixture.replace(/\r\n/g, '\n')).digest('hex'))
  assert.equal(record.frames, 60)

  const blank = new Surface(8, 8)
  blank.format = 'rgba16f'
  const stepped = fixture.replace('pointsEmit(seed: 0)', 'pointsEmit(seed: 0, iterationCount: 1)')
  assert.notEqual(stepped, fixture)
  const one = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories }).render(stepped, {
    width: 8, height: 8, seed: 1, time: 0.25, oneShot: 'initial', externalTextures: { imageTex: blank, textTex: blank },
  }).toRgba8()
  assert.equal(compareRgba8(one, golden.data, 2).pass, false)
})
