import assert from 'node:assert/strict'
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

test('quarter-turn Metal trig lowering reproduces Apple M4 bits for filter/rotate angles', () => {
  const runtime = new GlslCpuRuntime()
  const k = Math.fround(Math.fround(Math.PI * 2) * Math.fround(1 / 360))
  const rad45 = Math.fround(-45 * k)
  assert.equal(toBits(rad45), 0xbf490fdc)
  assert.equal(toBits(runtime.metalSin(rad45)), 0xbf3504f4)
  assert.equal(toBits(runtime.metalCos(rad45)), 0x3f3504f3)
  assert.ok(Math.abs(runtime.metalCos(rad45)) < Math.abs(runtime.metalSin(rad45)))

  for (const deg of [0, 15, 30, 45, 60, 90, 135, 180, 225, 270, 315, 360, -45, -90, -180, -360]) {
    const rad = Math.fround(-deg * k)
    assert.ok(Math.abs(runtime.metalSin(rad) - Math.sin(rad)) < 1e-6, `sin(${deg} deg)`)
    assert.ok(Math.abs(runtime.metalCos(rad) - Math.cos(rad)) < 1e-6, `cos(${deg} deg)`)
  }
  assert.equal(runtime.metalSin(0), 0)
  assert.equal(runtime.metalCos(0), 1)
  assert.ok(Number.isNaN(runtime.metalSin(Number.NaN)))
  assert.ok(Number.isNaN(runtime.metalCos(Number.POSITIVE_INFINITY)))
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
    assert.equal(entry.captureRecord.sourceRevision, 'fbe0ff3f41dc78cb8956fb2003f870f50a083fa9', key)
  }
})
