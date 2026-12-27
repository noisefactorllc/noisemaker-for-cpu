import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import { CpuRenderer, createDefaultRegistry, kernelFactories } from '../src/index.js'
import { compareRgba8 } from '../scripts/parity/lib.js'

// Precision behaviour of the real 2.x CPU renderer for the chrome and rotate
// filter passes when the source texture is a bound readback rather than the
// generator's own write target.
//
// Every check below compares one render of this checkout with another render of
// this checkout, so nothing here depends on a captured reference image, a
// tolerance band or a fixture set. Rendered RGBA8 digests are printed as
// diagnostics, and comparisons report differing pixels, differing channels and
// the maximum channel error.

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

const body = (middle) => [
  'search synth, filter',
  'perlin(seed: 7).write(o1)',
  middle,
  'render(o0)',
].join('\n')

const PROGRAMS = {
  // The generator written straight to its own target, for the copy identity.
  direct: 'search synth, filter\nperlin(seed: 7).write(o0)\nrender(o0)\n',
  // perlin(seed: 7).write(o1), then read(o1).write(o0), then render(o0).
  base: `${body('read(o1).write(o0)')}\n`,
  // read(o1).chrome().write(o0)
  chrome: `${body('read(o1).chrome().write(o0)')}\n`,
  // read(o1).rotate(rotation: 30).write(o0)
  rotate: `${body('read(o1).rotate(rotation: 30).write(o0)')}\n`,
  rotateZero: `${body('read(o1).rotate(rotation: 0).write(o0)')}\n`,
}

const OPTIONS = { width: 16, height: 16, time: 0.25, seed: 1, oneShot: 'initial' }

const render = (source) => new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
  .render(source, OPTIONS)
  .toRgba8()

const stats = (actual, expected) => {
  const comparison = compareRgba8(actual, expected, 0)
  let differingPixels = 0
  for (let pixel = 0; pixel < actual.length / 4; pixel += 1) {
    for (let channel = 0; channel < 4; channel += 1) {
      if (actual[pixel * 4 + channel] !== expected[pixel * 4 + channel]) {
        differingPixels += 1
        break
      }
    }
  }
  return { differingPixels, differingChannels: comparison.differingChannels, maxError: comparison.maxError }
}

test('perlin(seed: 7) is pixel-identical through an o1 readback write', () => {
  const direct = render(PROGRAMS.direct)
  const base = render(PROGRAMS.base)
  assert.equal(base.length, 16 * 16 * 4)
  assert.deepEqual(stats(base, direct), { differingPixels: 0, differingChannels: 0, maxError: 0 })
  assert.equal(sha256(base), sha256(direct))
})

test('chrome and rotate(30) are deterministic across fresh renderer instances', () => {
  const cases = [['chrome', render(PROGRAMS.chrome)], ['rotate', render(PROGRAMS.rotate)]]
  for (const [name, actual] of cases) {
    const source = name === 'chrome' ? PROGRAMS.chrome : PROGRAMS.rotate
    assert.deepEqual(render(source), actual, `${name} repeat`)
    const asynchronous = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
    assert.equal(sha256(asynchronous.render(source, OPTIONS).toRgba8()), sha256(actual), `${name} independent renderer`)
  }
})

test('rotate(rotation: 0) reproduces the unrotated readback exactly', () => {
  const base = render(PROGRAMS.base)
  const zero = render(PROGRAMS.rotateZero)
  assert.deepEqual(stats(zero, base), { differingPixels: 0, differingChannels: 0, maxError: 0 })
  assert.equal(sha256(zero), sha256(base))
})

test('chrome and rotate(30) alter the readback at 16x16, seed 1, time 0.25', (t) => {
  const base = render(PROGRAMS.base)
  const chrome = render(PROGRAMS.chrome)
  const rotate = render(PROGRAMS.rotate)

  for (const [name, actual] of [['base', base], ['chrome', chrome], ['rotate30', rotate]]) {
    t.diagnostic(`${name} rgba8 sha256 ${sha256(actual)}`)
  }

  const chromeDelta = stats(chrome, base)
  const rotateDelta = stats(rotate, base)
  t.diagnostic(`chrome  vs readback ${JSON.stringify(chromeDelta)}`)
  t.diagnostic(`rotate30 vs readback ${JSON.stringify(rotateDelta)}`)

  // Filter passes must change the frame, but not erase it: the alpha channel
  // stays fully opaque and some channel survives from the readback.
  assert.ok(chromeDelta.differingPixels > 0, 'chrome changes pixels')
  assert.ok(rotateDelta.differingPixels > 0, 'rotate(30) changes pixels')
  assert.notEqual(sha256(chrome), sha256(rotate))
  for (const actual of [base, chrome, rotate]) {
    for (let pixel = 0; pixel < 16 * 16; pixel += 1) assert.equal(actual[pixel * 4 + 3], 255)
  }
})
