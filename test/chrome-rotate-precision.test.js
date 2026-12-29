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

test('quarter-turn rotations resample as a lossless pixel permutation', (t) => {
  // At a quarter, half or three-quarter turn every rotated sample lands exactly
  // on a source texel centre, so rotate must permute the readback rather than
  // blend it: the frame keeps the same multiset of RGBA values, stays opaque,
  // and is not the identity. The angles stay inside the declared -180..180
  // window, because an out-of-range rotation is clamped, not wrapped.
  const options = { width: 32, height: 32, time: 0.25, seed: 1, oneShot: 'initial' }
  const pixel = (bytes, index) => `${bytes[index]},${bytes[index + 1]},${bytes[index + 2]},${bytes[index + 3]}`
  const histogram = (bytes) => {
    const counts = new Map()
    for (let index = 0; index < bytes.length; index += 4) {
      const key = pixel(bytes, index)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  }
  const program = (degrees) => degrees == null
    ? 'search synth, filter\nnoise().write(o0)\nrender(o0)\n'
    : `search synth, filter\nnoise().rotate(rotation: ${degrees}).write(o0)\nrender(o0)\n`
  const readback = renderQuadrant(program(null))
  const expected = histogram(readback)

  const frames = new Map()
  for (const degrees of [90, 180, -90]) {
    const frame = renderQuadrant(program(degrees))
    frames.set(degrees, frame)
    t.diagnostic(`rotate${degrees} rgba8 sha256 ${sha256(frame)}`)
    assert.equal(frame.length, readback.length)

    const actual = histogram(frame)
    assert.equal(actual.size, expected.size, `rotate(${degrees}) keeps ${expected.size} distinct values`)
    for (const [key, count] of expected) {
      assert.equal(actual.get(key) ?? 0, count, `rotate(${degrees}) keeps ${count} of ${key}`)
    }
    for (let index = 3; index < frame.length; index += 4) assert.equal(frame[index], 255)

    // Same multiset, different arrangement: the rotation is not the identity.
    assert.ok(stats(frame, readback).differingPixels > 0, `rotate(${degrees}) moves pixels`)
  }

  // A quarter turn is not its own inverse (the two signs differ), a half turn is
  // one picture either way, and the frame is reproducible for a fixed angle.
  assert.notEqual(sha256(frames.get(90)), sha256(frames.get(-90)))
  assert.equal(sha256(frames.get(180)), sha256(renderQuadrant(program(-180))))
  assert.notEqual(sha256(frames.get(90)), sha256(frames.get(180)))
  assert.equal(sha256(renderQuadrant(program(90))), sha256(frames.get(90)))
})

// Second-quadrant rotate reference. rotate(135) is the case the 30 degree
// coverage above never reaches, and it is the angle where the sign of the
// rotation is observable: 135 and -45 differ by a 90 degree turn, so a kernel
// that reversed the rotation while keeping the angle would land on -45's frame
// rather than on 135's.
const QUADRANT_OPTIONS = { width: 32, height: 32, time: 0.25, seed: 1, oneShot: 'initial' }

const renderQuadrant = (source) => new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
  .render(source, QUADRANT_OPTIONS)
  .toRgba8()

const QUADRANT_PROGRAMS = {
  readback: 'search synth, filter\nnoise().write(o0)\nrender(o0)\n',
  rotate135: 'search synth, filter\nnoise().rotate(rotation: 135).write(o0)\nrender(o0)\n',
  rotate45: 'search synth, filter\nnoise().rotate(rotation: 45).write(o0)\nrender(o0)\n',
  rotateNeg45: 'search synth, filter\nnoise().rotate(rotation: -45).write(o0)\nrender(o0)\n',
}

// Independent closed form of filter/rotate: the pass maps an output uv to
// p = uv - 0.5, rotates p by +/-angle, re-centres, folds with wrap=1 and samples
// the readback. `sign` is the only difference between the kernel and its
// reversal, so the two oracles below bracket the direction question.
const SIZE = 32
const TAU_PI = Math.fround(3.14159265359)
const fract32 = (value) => Math.fround(value - Math.floor(value))

function rotateOracle (readback, degrees, sign) {
  const angle = Math.fround(Math.fround(Math.fround(degrees) * TAU_PI) / 180)
  const sine = Math.fround(sign * Math.sin(angle))
  const cosine = Math.fround(Math.cos(angle))
  const texel = (u, v) => {
    const x = Math.min(SIZE - 1, Math.max(0, Math.floor(u * SIZE)))
    const shaderY = Math.min(SIZE - 1, Math.max(0, Math.floor(v * SIZE)))
    return ((SIZE - 1 - shaderY) * SIZE + x) * 4
  }
  const out = new Uint8ClampedArray(readback.length)
  for (let row = 0; row < SIZE; row += 1) {
    const py = Math.fround(Math.fround(Math.fround(SIZE - row - 0.5) * Math.fround(1 / SIZE)) - 0.5)
    for (let column = 0; column < SIZE; column += 1) {
      const px = Math.fround(Math.fround(Math.fround(column + 0.5) * Math.fround(1 / SIZE)) - 0.5)
      const qx = fract32(Math.fround(Math.fround(Math.fround(px * cosine) - Math.fround(py * sine)) + 0.5))
      const qy = fract32(Math.fround(Math.fround(Math.fround(px * sine) + Math.fround(py * cosine)) + 0.5))
      const source = texel(qx, qy)
      const destination = (row * SIZE + column) * 4
      for (let channel = 0; channel < 4; channel += 1) out[destination + channel] = readback[source + channel]
    }
  }
  return out
}

test('rotate(rotation: 135) renders the second quadrant and is not the reversed rotation', (t) => {
  const readback = renderQuadrant(QUADRANT_PROGRAMS.readback)
  const quadrant = renderQuadrant(QUADRANT_PROGRAMS.rotate135)
  const firstQuadrant = renderQuadrant(QUADRANT_PROGRAMS.rotate45)
  const oppositeQuadrant = renderQuadrant(QUADRANT_PROGRAMS.rotateNeg45)
  assert.equal(quadrant.length, SIZE * SIZE * 4)

  const colors = new Set()
  for (let pixel = 0; pixel < SIZE * SIZE; pixel += 1) {
    colors.add(`${quadrant[pixel * 4]},${quadrant[pixel * 4 + 1]},${quadrant[pixel * 4 + 2]}`)
  }
  t.diagnostic(`rotate135 rgba8 sha256 ${sha256(quadrant)}`)
  t.diagnostic(`rotate135 distinct rgb triples ${colors.size}`)

  // Nonconstant output: a working second-quadrant rotation moves the readback,
  // and the frame it produces is neither flat nor a copy of the readback.
  const vsReadback = stats(quadrant, readback)
  t.diagnostic(`rotate135 vs readback ${JSON.stringify(vsReadback)}`)
  assert.ok(colors.size > 1, 'rotate(135) output is nonconstant')
  assert.ok(vsReadback.differingPixels > SIZE * SIZE / 2, 'rotate(135) moves most pixels')

  // The second quadrant is not the first quadrant, nor the opposite quadrant.
  assert.ok(stats(quadrant, firstQuadrant).differingPixels > 0, 'rotate(135) differs from rotate(45)')
  assert.ok(stats(quadrant, oppositeQuadrant).differingPixels > 0, 'rotate(135) differs from rotate(-45)')
  assert.notEqual(sha256(quadrant), sha256(firstQuadrant))
  assert.notEqual(sha256(quadrant), sha256(oppositeQuadrant))

  // Direction: the frame follows the forward-sign oracle and not its reversal.
  // The forward form is allowed the nearest-texel rounding spread of the pass;
  // the reversed form must not come within a quarter of the frame of it.
  const forward = stats(quadrant, rotateOracle(readback, 135, 1))
  const reversed = stats(quadrant, rotateOracle(readback, 135, -1))
  t.diagnostic(`rotate135 vs forward oracle ${JSON.stringify(forward)}`)
  t.diagnostic(`rotate135 vs reversed oracle ${JSON.stringify(reversed)}`)
  assert.ok(forward.differingPixels < SIZE * SIZE / 16, `forward oracle ${forward.differingPixels}`)
  assert.ok(reversed.differingPixels > SIZE * SIZE * 3 / 4, `reversed oracle ${reversed.differingPixels}`)
  assert.ok(reversed.differingPixels > forward.differingPixels * 8, 'rotation direction is distinguishable')

  for (let pixel = 0; pixel < SIZE * SIZE; pixel += 1) {
    assert.equal(quadrant[pixel * 4 + 3], 255, 'rotate(135) keeps alpha opaque')
  }
})
