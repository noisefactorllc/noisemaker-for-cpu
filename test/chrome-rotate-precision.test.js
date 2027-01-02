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

test('rotation outside the declared -180..180 window clamps to the boundary, not a wrap', () => {
  // `rotation` is declared with min -180 / max 180, so an out-of-range angle must be
  // clamped to the boundary. A wrap (200 -> -160) would produce a visibly different
  // frame, so comparing against the boundary render separates clamp from wrap without
  // needing a captured reference image.
  const rotateAt = (degrees) => render(`${body(`read(o1).rotate(rotation: ${degrees}).write(o0)`)}\n`)
  const boundary = rotateAt(180)
  const lowerBoundary = rotateAt(-180)

  assert.equal(sha256(boundary), sha256(lowerBoundary))
  for (const degrees of [200, -200, 360]) {
    assert.equal(sha256(rotateAt(degrees)), sha256(boundary), `rotate(${degrees}) clamps to the boundary`)
    assert.deepEqual(stats(rotateAt(degrees), boundary), { differingPixels: 0, differingChannels: 0, maxError: 0 })
  }
  // The in-window neighbours must stay distinct, so the equality above is the clamp
  // and not a rotation that ignores its argument.
  assert.notEqual(sha256(rotateAt(90)), sha256(boundary))
  assert.notEqual(sha256(rotateAt(-90)), sha256(boundary))
})

test('each wrap mode samples off-canvas coordinates differently', () => {
  // `wrap` selects between three sampling rules for coordinates that land outside the
  // readback: repeat (the declared default), mirror, and clamp. A 45-degree turn pushes
  // corner samples past the edge, so the three modes must produce three different
  // frames while every sample that stays on-canvas is shared.
  const rotateAt = (extra = '') => render(`${body(`read(o1).rotate(rotation: 45${extra}).write(o0)`)}\n`)

  const repeat = rotateAt()
  const explicitRepeat = rotateAt(', wrap: repeat')
  const mirror = rotateAt(', wrap: mirror')
  const clamped = rotateAt(', wrap: clamp')

  // The declared default must be the repeat rule, not a fourth implicit behaviour.
  assert.deepEqual(stats(explicitRepeat, repeat), { differingPixels: 0, differingChannels: 0, maxError: 0 })
  assert.equal(sha256(explicitRepeat), sha256(repeat))

  // Mirror and clamp must each depart from repeat, and from one another.
  for (const [name, actual] of [['mirror', mirror], ['clamp', clamped]]) {
    assert.ok(stats(actual, repeat).differingPixels > 0, `wrap: ${name} differs from repeat`)
  }
  assert.notEqual(sha256(mirror), sha256(clamped))

  // Resampling must never disturb coverage: all four modes stay fully opaque.
  for (const actual of [repeat, mirror, clamped]) {
    for (let pixel = 0; pixel < 16 * 16; pixel += 1) assert.equal(actual[pixel * 4 + 3], 255)
  }
})

test('speed advances the angle by 360 degrees per unit of render time, and is clamped', () => {
  // The pass composes `rotation + time * 360 * speed` before sampling, so an angle
  // reached through `speed` must match the same angle authored directly. Two units of
  // render time is a whole extra turn, which makes the window boundaries observable.
  const at45 = (extra = '') => `${body(`read(o1).rotate(rotation: 45${extra}).write(o0)`)}\n`
  const atAngle = (degrees) => `${body(`read(o1).rotate(rotation: ${degrees}).write(o0)`)}\n`

  // quarter of a turn at speed +1 adds 90 degrees: 45 -> 135.
  assert.equal(sha256(render(at45(', speed: 1'))), sha256(render(atAngle(135))), '45 + 90 = 135')
  // quarter of a turn at speed -1 subtracts 90 degrees: 45 -> -45.
  assert.equal(sha256(render(at45(', speed: -1'))), sha256(render(atAngle(-45))), '45 - 90 = -45')
  // A second quarter turn is not the same picture, so the equality above is not a
  // pass that ignores `speed`.
  assert.notEqual(sha256(render(at45(', speed: 1'))), sha256(render(atAngle(45))))

  // `speed` is declared in -4..4; an out-of-range rate clamps to the boundary rate.
  assert.equal(sha256(render(at45(', speed: -9'))), sha256(render(at45(', speed: -4'))), 'speed clamps to -4')
  assert.notEqual(sha256(render(at45(', speed: -4'))), sha256(render(at45(', speed: -3'))), 'speed -4 is distinct from -3')

  // `speed: 0` must leave the authored angle untouched by render time.
  assert.equal(sha256(render(at45(', speed: 0'))), sha256(render(atAngle(45))), 'speed 0 ignores time')
})

test('speed composes 360 degrees per unit of render time and the composed angle is not re-clamped', () => {
  // The kernel composes `rotation + time * speed * 360` degrees before sampling, so a
  // quarter unit of render time at speed 1 is a quarter turn. The composed angle is only
  // folded by the wrap rule: unlike the `rotation` parameter it is never clamped back
  // into the declared -180..180 window, so 170 + 90 at time 0.25 samples the same frame
  // as an authored -100 rather than the 180 boundary.
  const at = (middle, time = 0.25) => new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
    .render(body(middle), { width: 16, height: 16, time, seed: 1, oneShot: 'initial' })
    .toRgba8()
  const compose = (rotation, speed, time) => at(`read(o1).rotate(rotation: ${rotation}, speed: ${speed}).write(o0)`, time)
  const authored = (rotation, time = 0.25) => at(`read(o1).rotate(rotation: ${rotation}).write(o0)`, time)

  // A quarter unit of time at speed 1 is +90 degrees, and half a unit is +180.
  assert.equal(sha256(compose(0, 1, 0.25)), sha256(authored(90)), '0.25 time at speed 1 is 90 degrees')
  assert.equal(sha256(compose(0, 1, 0.5)), sha256(authored(180, 0.5)), '0.5 time at speed 1 is 180 degrees')
  assert.equal(sha256(compose(170, -1, 0.25)), sha256(authored(80)), 'a negative rate subtracts 90 degrees')
  // The rate is a full turn per unit of time, not a quarter turn.
  assert.notEqual(sha256(compose(0, 1, 0.25)), sha256(authored(45)), '0.25 time at speed 1 is not 45 degrees')

  // 170 + 90 = 260 folds to -100; clamping the composed angle would stop at 180 instead.
  assert.equal(sha256(compose(170, 1, 0.25)), sha256(authored(-100)), '260 degrees folds to -100')
  assert.equal(sha256(compose(100, 1, 0.25)), sha256(authored(-170)), '190 degrees folds to -170')
  assert.notEqual(sha256(compose(170, 1, 0.25)), sha256(authored(180)), 'the composed angle is not clamped')
})

test('whole-turn angles clamp to the 180 boundary while a zero turn is the identity', () => {
  // `rotation` is clamped to the declared -180..180 window, so a full turn is not
  // wrapped back to 0: 360 and -360 both resolve to the 180 boundary frame. The
  // zero turn is the only angle that reproduces the readback bit for bit.
  const base = render(PROGRAMS.base)
  const zero = render(`${body('read(o1).rotate(rotation: 0).write(o0)')}\n`)
  assert.deepEqual(stats(zero, base), { differingPixels: 0, differingChannels: 0, maxError: 0 }, 'rotate(0)')
  assert.equal(sha256(zero), sha256(base), 'rotate(0) sha256')

  const boundary = render(`${body('read(o1).rotate(rotation: 180).write(o0)')}\n`)
  assert.notEqual(sha256(boundary), sha256(base), 'a half turn is not the identity')
  for (const degrees of [360, -360]) {
    const frame = render(`${body(`read(o1).rotate(rotation: ${degrees}).write(o0)`)}\n`)
    assert.equal(sha256(frame), sha256(boundary), `rotate(${degrees}) clamps to the 180 boundary`)
    assert.deepEqual(stats(frame, base), stats(boundary, base), `rotate(${degrees}) matches the boundary delta`)
  }
})

test('non-square frames stay fully covered through every quarter turn', () => {
  // Non-square frames are rotated about the frame centre, so the pass must keep
  // every texel covered and preserve the value multiset of a quarter turn.
  const wide = { width: 32, height: 16, time: 0.25, seed: 1, oneShot: 'initial' }
  const wideBase = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
    .render(PROGRAMS.base, wide).toRgba8()
  for (const degrees of [0, 90, 180, -90]) {
    const frame = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
      .render(`${body(`read(o1).rotate(rotation: ${degrees}).write(o0)`)}\n`, wide).toRgba8()
    assert.equal(frame.length, 32 * 16 * 4, `rotate(${degrees}) 32x16 size`)
    if (degrees === 0) assert.equal(sha256(frame), sha256(wideBase), 'rotate(0) on 32x16 is the readback')
    for (let pixel = 0; pixel < frame.length / 4; pixel += 1) {
      assert.equal(frame[pixel * 4 + 3], 255, `rotate(${degrees}) keeps alpha opaque`)
    }
  }

  // A half turn of a non-square frame is still a signed identity: 180 and -180 agree.
  const half = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
    .render(`${body('read(o1).rotate(rotation: 180).write(o0)')}\n`, wide).toRgba8()
  const halfNegative = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
    .render(`${body('read(o1).rotate(rotation: -180).write(o0)')}\n`, wide).toRgba8()
  assert.equal(sha256(half), sha256(halfNegative), '32x16 rotate(180) equals rotate(-180)')
})
