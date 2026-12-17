import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { GlslCpuRuntime } from '../src/csl/glsl-runtime.js'
import { CpuRenderer, createDefaultRegistry, kernelFactories } from '../src/index.js'
import { readPng } from '../src/node/png.js'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const f32Buf = new Float32Array(1)
const u32Buf = new Uint32Array(f32Buf.buffer)
const toBits = (value) => {
  f32Buf[0] = value
  return u32Buf[0]
}

const compareBytes = (actual, expected) => {
  assert.equal(actual.length, expected.length)
  let maxError = 0
  let differingChannels = 0
  for (let i = 0; i < actual.length; i += 1) {
    const diff = Math.abs(actual[i] - expected[i])
    if (diff > 0) differingChannels += 1
    if (diff > maxError) maxError = diff
  }
  return { maxError, differingChannels }
}

const renderDefault = async (effectId) => {
  const stem = effectId.replace('/', '__')
  const source = await readFile(join(projectRoot, `parity/upstream-defaults/${stem}.dsl`), 'utf8')
  const golden = await readPng(join(projectRoot, `parity/goldens/defaults/${stem}.golden.png`))
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
  const actual = renderer.render(source, { width: 8, height: 8, time: 0.25, seed: 1, oneShot: 'initial' }).toRgba8()
  return compareBytes(actual, golden.data)
}

test('Metal trig lowering reproduces measured Apple M4 bits across all quadrants', () => {
  const runtime = new GlslCpuRuntime()
  const k = Math.fround(Math.fround(Math.PI * 2) * Math.fround(1 / 360))
  const expectedBits = [
    [30, 0xbf060a93, 0xbf000001, 0x3f5db3d7],
    [45, 0xbf490fdc, 0xbf3504f4, 0x3f3504f3],
    [-45, 0x3f490fdc, 0x3f3504f4, 0x3f3504f3],
    [60, 0xbf860a93, 0xbf5db3d8, 0x3efffffc],
    [90, 0xbfc90fdc, 0xbf800000, 0xb42eef4c],
    [135, 0xc016cbe5, 0xbf3504f0, 0xbf3504f5],
    [-135, 0x4016cbe5, 0x3f3504f0, 0xbf3504f5],
    [150, 0xc0278d37, 0xbefffffc, 0xbf5db3d8],
  ]
  for (const [deg, radBits, sinBits, cosBits] of expectedBits) {
    const rad = Math.fround(-deg * k)
    assert.equal(toBits(rad), radBits, `rad(${deg} deg)`)
    assert.equal(toBits(runtime.metalSin(rad)), sinBits, `sin(${deg} deg)`)
    assert.equal(toBits(runtime.metalCos(rad)), cosBits, `cos(${deg} deg)`)
  }
  assert.ok(Math.abs(runtime.metalCos(Math.fround(-45 * k))) < Math.abs(runtime.metalSin(Math.fround(-45 * k))))

  for (const deg of [0, 15, 30, 45, 60, 90, 135, 180, 225, 270, 315, 360, -45, -90, -135, -180, -360]) {
    const rad = Math.fround(-deg * k)
    assert.ok(Math.abs(runtime.metalSin(rad) - Math.sin(rad)) < 1e-6, `sin(${deg} deg)`)
    assert.ok(Math.abs(runtime.metalCos(rad) - Math.cos(rad)) < 1e-6, `cos(${deg} deg)`)
  }
  assert.ok(Object.is(runtime.metalSin(0), 0))
  assert.ok(Object.is(runtime.metalSin(-0), -0))
  assert.equal(runtime.metalCos(0), 1)
  assert.equal(runtime.metalCos(-0), 1)
  assert.ok(Number.isNaN(runtime.metalSin(Number.NaN)))
  assert.ok(Number.isNaN(runtime.metalCos(Number.POSITIVE_INFINITY)))
  assert.ok(Number.isNaN(runtime.metalCos(Number.NEGATIVE_INFINITY)))
})

test('shaders 1 filter/rotate matches recorded Apple M4 WebGL2 captures across non-default angles and sizes', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
  // RGBA8 SHA-256 digests recorded from Chrome 158.0.8127.108 WebGL2 (ANGLE Metal, Apple M4)
  // at pinned upstream revision fbe0ff3f41dc78cb8956fb2003f870f50a083fa9, time 0.25, seed 1.
  const captures = [
    [135, 8, 'eddc9fb47ee0dfc25fd19c8cf4373d682e2ce1851801f849820f34eef7d1c9e6'],
    [135, 32, '190932375dfa8b877e5c538f66c1552d4053c8be8bb8bae071ee76e02c6fe8d7'],
    [135, 64, 'ffaea84b13ddc6374530d5f78ab22b052dfd8384a0e1ec61547b3a2ca0d070d1'],
    [-135, 8, '9cf1312bf0a6955d3edec8cb88a97de4320999b570b692bde74fc832530b263c'],
    [-135, 32, '48d43051d3ac9d3083f4cc507decfb3c94499e52f136a711f2234cd7f35c0bd8'],
    [-135, 64, 'a0b7fd7fcf2766064b4987ffecff5fe737cade16585c0ee3972e39382d003adf'],
    [45, 8, 'df784d6649cb075825b2950449ed9e927c1bfad99b2cdb9586eb548884b74839'],
    [45, 32, '8a36e60f9c3c8d9bdf71f64fa1250fa7d3dc71ed6f1f05bdd5e0c5eb34cdd75d'],
    [45, 64, '59dddcde00a408401dfbeb97a5813e608002421be668073ee56c6da9c2140489'],
    [-45, 32, '7bcb2bd277a0ea3d3ed4445bffb95ed2090ac2e8029224612afb1941aa4d3ba4'],
    [30, 32, '40ef9827e63a8acd340de912c1369d176d0c320feaec2580eebc2bd06fbc1516'],
    [60, 32, '45d2de18a805657746dbf2329af0ab9351ab19aaa39d8e2e870a00a648b8195a'],
  ]
  for (const [rotation, size, expectedSha256] of captures) {
    const source = `search synth, filter\nshaders 1\nnoise(seed: 1, ridges: true).rotate(rotation: ${rotation}, speed: 0).write(o0)`
    const rgba8 = renderer.render(source, { width: size, height: size, time: 0.25, seed: 1, oneShot: 'initial' }).toRgba8()
    const digest = createHash('sha256').update(rgba8).digest('hex')
    assert.equal(digest, expectedSha256, `rotate(${rotation}) ${size}x${size}`)
  }
})

test('filter/chrome, filter/edge, and filter/rotate match the recorded M4 default goldens', async () => {
  const edge = await renderDefault('filter/edge')
  assert.equal(edge.maxError, 0)
  assert.equal(edge.differingChannels, 0)

  const rotate = await renderDefault('filter/rotate')
  assert.equal(rotate.maxError, 0)
  assert.equal(rotate.differingChannels, 0)

  const chrome = await renderDefault('filter/chrome')
  assert.ok(chrome.maxError <= 1, `filter/chrome maxError=${chrome.maxError}`)
  assert.ok(chrome.differingChannels <= 1, `filter/chrome differingChannels=${chrome.differingChannels}`)

  // Verify the compiled chrome blur passes lower smoothness/100 via float32
  // reciprocal multiplication so smoothness=40 produces radius < 7 (six taps).
  const chromeKernelSource = kernelFactories.get('filter/chrome:chBlurH').toString()
  assert.match(chromeKernelSource, /cpu_float\(smoothness\)\s*\*\s*cpu_float\(0\.009999999776482582\)/)
  const chromeBlurVSource = kernelFactories.get('filter/chrome:chBlurV').toString()
  assert.match(chromeBlurVSource, /cpu_float\(smoothness\)\s*\*\s*cpu_float\(0\.009999999776482582\)/)
})

test('GAP-050 replaced default goldens record pinned M4 capture provenance', async () => {
  const manifest = JSON.parse(await readFile(join(projectRoot, 'parity/goldens/provenance.json'), 'utf8'))
  const records = JSON.parse(await readFile(join(projectRoot, 'scripts/parity/capture-records.json'), 'utf8'))
  const replaced = [
    'filter/bloom',
    'filter/chrome',
    'filter/degauss',
    'filter/edge',
    'filter/emboss',
    'filter/grade',
    'filter/lensFlare',
    'filter/lowPoly',
    'filter/normalize',
    'filter/osd',
    'filter/rotate',
    'filter/scanlineError',
    'filter/unsharpMask',
    'mixer/centerMask',
    'mixer/channelCombine',
    'synth/gradient',
    'synth/shape',
  ]
  for (const id of replaced) {
    const key = `defaults/${id.replace('/', '__')}.golden.png`
    const entry = manifest.goldens[key]
    assert.ok(entry?.captureRevision, `${key}: missing captureRevision`)
    assert.ok(entry?.captureRecord, `${key}: missing captureRecord`)
    assert.deepEqual(records[key].captureRecord, entry.captureRecord, `${key}: record mismatch`)
    const previous = entry.captureRecord.sourceRevision === '0bd35aa1adf866a17d22f4cbff1a3d0597625f7c'
      ? entry.captureRecord.replaces.captureRecord
      : entry.captureRecord
    const original = (previous.sourceRevision === '74aae7c5dd3a641a74131651a82104897d57e2dc' ||
      previous.sourceRevision === '50d8877f11a9870994274e0213eebb9b06729733')
      ? previous.replaces.captureRecord
      : previous
    assert.equal(original.sourceRevision, 'fbe0ff3f41dc78cb8956fb2003f870f50a083fa9', key)
  }
})
