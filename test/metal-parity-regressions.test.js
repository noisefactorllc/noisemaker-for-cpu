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

test('Metal trig lowering is pure in float32 and keeps sin signed zero', () => {
  const runtime = new GlslCpuRuntime()
  // The lowering consumes float32 operands, so results must not depend on the
  // float64 tail of the argument that float32 cannot represent.
  const probes = [-1e-46, -5e-46, -1e-47, -5e-324, 1e-46, 1e-45, -1e-45, 1e-40, -1e-40,
    0, -0, 1e20, -1e20, 1e30, -1e30, 3.4e38, -3.4e38, 0.5, -2.25, 13176795]
  for (let i = 0; i < 4096; i += 1) probes.push((i - 2048) * 0.0173309)
  for (const value of probes) {
    const narrowed = Math.fround(value)
    assert.equal(toBits(runtime.metalSin(value)), toBits(runtime.metalSin(narrowed)), `sin purity at ${value}`)
    assert.equal(toBits(runtime.metalCos(value)), toBits(runtime.metalCos(narrowed)), `cos purity at ${value}`)
    assert.equal(toBits(runtime.metalCosineWeight(value)), toBits(runtime.metalCosineWeight(narrowed)), `weight purity at ${value}`)
  }

  // Negatives that round to a float32 -0 operand must yield -0, not +0.
  assert.ok(Object.is(runtime.metalSin(-1e-47), -0))
  assert.ok(Object.is(runtime.metalSin(-5e-324), -0))
  assert.ok(Object.is(runtime.metalSin(-0), -0))
  assert.ok(Object.is(runtime.metalSin(1e-47), 0))
  assert.ok(Object.is(runtime.metalSin(0), 0))
  // Sign symmetry holds in the reduced path (|q| within the quarter-turn table).
  // Past that bound the residual collapses to zero and its sign is IEEE
  // degenerate, so only cos and the weight are asserted there.
  for (const value of [1e-47, 1e-40, 1e-30, 0.5, 12.5, 1e4, 1e6, 13176795, -13176795]) {
    assert.equal(toBits(runtime.metalSin(-value)), toBits(-runtime.metalSin(value)), `sin odd at ${value}`)
    assert.equal(toBits(runtime.metalCos(-value)), toBits(runtime.metalCos(value)), `cos even at ${value}`)
  }
  // cos and the weight keep their magnitude mirror well past the table bound,
  // where the residual is zero and the reduction switches to the coarse branch.
  // Only the sign of a zero result is degenerate there, so compare magnitudes.
  for (const value of [3156709474304, 13999999952093184, 2241815222681600, 1e15, 1e20, 1e30, 3.4e38]) {
    assert.equal(toBits(Math.abs(runtime.metalCos(-value))), toBits(Math.abs(runtime.metalCos(value))), `cos magnitude even at ${value}`)
    assert.equal(toBits(runtime.metalCosineWeight(-value)), toBits(runtime.metalCosineWeight(value)), `weight even at ${value}`)
    const weight = runtime.metalCosineWeight(value)
    assert.ok(weight >= 0 && weight <= 1, `weight(${value}) = ${weight} escapes [0, 1]`)
    assert.ok(Math.abs(runtime.metalSin(value)) <= 1, `sin(${value}) escapes [-1, 1]`)
    assert.ok(Math.abs(runtime.metalCos(value)) <= 1, `cos(${value}) escapes [-1, 1]`)
  }
})

test('Metal trig lowering rejects non-finite and float32-overflowing operands', () => {
  const runtime = new GlslCpuRuntime()
  // Values that are finite in float64 but overflow to a float32 infinity are a
  // distinct branch from the float64-tail case: the lowering must see the
  // overflowed operand and refuse it rather than reduce a huge finite value.
  for (const value of [1e39, -1e39, 1e300, -1e300, 3.5e38, -3.5e38, Number.MAX_VALUE]) {
    assert.ok(Number.isNaN(runtime.metalSin(value)), `sin(${value})`)
    assert.ok(Number.isNaN(runtime.metalCos(value)), `cos(${value})`)
    assert.ok(Number.isNaN(runtime.metalCosineWeight(value)), `weight(${value})`)
  }
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -Number.NaN]) {
    assert.ok(Number.isNaN(runtime.metalSin(value)), `sin(${value})`)
    assert.ok(Number.isNaN(runtime.metalCos(value)), `cos(${value})`)
    assert.ok(Number.isNaN(runtime.metalCosineWeight(value)), `weight(${value})`)
  }
  // The largest float32 magnitude must still be accepted, so the guard is on the
  // narrowed operand and not on a magnitude threshold below it.
  for (const value of [3.4e38, -3.4e38]) {
    assert.equal(Number.isNaN(runtime.metalSin(value)), false, `sin(${value}) stays finite`)
    assert.equal(Number.isNaN(runtime.metalCos(value)), false, `cos(${value}) stays finite`)
  }
  // Bracket the narrowing boundary exactly: the largest finite float32 is
  // accepted, the smallest float64 that rounds past it is not. Both are finite
  // in float64, so only the narrowed operand separates them.
  const maxF32 = 3.4028234663852886e38
  const pastF32 = 3.4028235677973366e38
  assert.equal(Math.fround(pastF32), Number.POSITIVE_INFINITY, 'probe must overflow float32')
  assert.equal(Number.isFinite(Math.fround(maxF32)), true, 'probe must stay inside float32')
  assert.equal(Number.isNaN(runtime.metalSin(maxF32)), false, `sin(${maxF32}) stays finite`)
  assert.equal(Number.isNaN(runtime.metalCosineWeight(maxF32)), false, `weight(${maxF32}) stays finite`)
  assert.ok(Number.isNaN(runtime.metalSin(pastF32)), `sin(${pastF32}) rejects the overflow`)
  assert.ok(Number.isNaN(runtime.metalCos(pastF32)), `cos(${pastF32}) rejects the overflow`)
  assert.ok(Number.isNaN(runtime.metalCosineWeight(pastF32)), `weight(${pastF32}) rejects the overflow`)
})

test('Metal trig results stay float32-exact and bounded across a deterministic sweep', () => {
  const runtime = new GlslCpuRuntime()
  // Deterministic LCG so a failure reproduces from the seed alone.
  let state = 0x2545f491
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  // The fused (1 - cos) / 2 subtraction cannot round to a value outside this
  // band; it is the recorded M4 artifact and must not be clamped away, because
  // clamping would move the default goldens.
  const band = 2 ** -24
  // Control for the guard below: a genuine float64 result must fail it. Without
  // this, a narrowing helper or a Float32Array round-trip would make the
  // assertion pass for every input and the guard could never catch a leak.
  assert.equal(Object.is(Math.sin(0.3), Math.fround(Math.sin(0.3))), false,
    'float32-exactness guard must discriminate an unrounded float64 result')
  // Object.is, not toBits: toBits stores through a Float32Array, which frounds
  // its argument first, so `toBits(y) === toBits(fround(y))` is always true and
  // could never fail. Object.is still separates +0 from -0 and sees the tail.
  assert.equal(Object.is(runtime.metalCosineWeight(0.3), Math.fround(runtime.metalCosineWeight(0.3))), true)
  // The evenness check must see the float64 tail of its argument, not just the
  // narrowed operand: these probes are not float32-representable. Object.is is
  // used so a signed-zero result still has to match; toBits would hide +0 vs -0.
  for (const value of [0.3, 12.566370614359172, 1e-46, 3.0000000000000004]) {
    assert.notEqual(Math.fround(value), value, `probe ${value} must carry an f64 tail`)
    assert.ok(Object.is(runtime.metalCosineWeight(-value), runtime.metalCosineWeight(value)),
      `weight even across the f64 tail at ${value}`)
    assert.ok(Object.is(runtime.metalSin(-value), -runtime.metalSin(value)),
      `sin odd across the f64 tail at ${value}`)
    assert.ok(Object.is(runtime.metalSin(value), runtime.metalSin(Math.fround(value))),
      `sin ignores the f64 tail at ${value}`)
  }
  let weightMin = Infinity
  let weightMax = -Infinity
  // A degenerate lowering (all zeros, or cos ignoring the reduction) passes the
  // range and evenness checks below. These invariants pin the actual values:
  // sin^2 + cos^2 = 1, the (1 - cos) / 2 definition of the weight, and real
  // accuracy against the platform libm inside the reduction's exact range.
  let identityError = 0
  let accuracyError = 0
  let weightError = 0
  for (let i = 0; i < 20000; i += 1) {
    const x = Math.fround((next() * 2 - 1) * 10 ** (Math.floor(next() * 20) - 6))
    const sin = runtime.metalSin(x)
    const cos = runtime.metalCos(x)
    for (const [name, fn] of [['sin', runtime.metalSin], ['cos', runtime.metalCos]]) {
      const y = fn(x)
      assert.ok(y >= -1 && y <= 1, `${name}(${x}) = ${y} escapes [-1, 1]`)
      // Object.is, not a Float32Array round-trip: storing through a
      // Float32Array frounds first, which would make this assertion vacuous.
      assert.ok(Object.is(y, Math.fround(y)), `${name}(${x}) is not float32-exact`)
    }
    const weight = runtime.metalCosineWeight(x)
    assert.ok(Object.is(weight, Math.fround(weight)), `weight(${x}) is not float32-exact`)
    assert.ok(Object.is(weight, runtime.metalCosineWeight(-x)), `weight is not even at ${x}`)
    const identity = Math.abs(sin * sin + cos * cos - 1)
    if (identity > identityError) identityError = identity
    const relation = Math.abs(weight - (1 - cos) / 2)
    if (relation > weightError) weightError = relation
    if (Math.abs(x) <= 64) {
      const drift = Math.max(Math.abs(sin - Math.sin(x)), Math.abs(cos - Math.cos(x)))
      if (drift > accuracyError) accuracyError = drift
    }
    if (weight < weightMin) weightMin = weight
    if (weight > weightMax) weightMax = weight
  }
  assert.ok(weightMin >= -band, `weight floor ${weightMin} left the recorded band`)
  assert.ok(weightMax <= 1 + band, `weight ceiling ${weightMax} left the recorded band`)
  // sin^2 + cos^2 stays within the float32 product round-off of 1.
  assert.ok(identityError <= 2 ** -21, `sin^2 + cos^2 drifted by ${identityError}`)
  // The weight is the fused (1 - cos) / 2 of the same cosine, to one f32 ulp.
  assert.ok(weightError <= band, `weight drifted ${weightError} from (1 - cos) / 2`)
  // Real accuracy inside the quarter-turn table range, so a zeroed or clamped
  // lowering cannot satisfy the invariants above by collapsing to a constant.
  assert.ok(accuracyError <= 2 ** -20, `trig drifted ${accuracyError} from libm within |x| <= 64`)
})

test('rotation matrix multiply isolates its arguments and propagates NaN per component', () => {
  const runtime = new GlslCpuRuntime()
  // The matrix argument is read-only: a caller reusing it across pixels must not
  // observe mutations, and the in-place result must alias the input vector.
  const matrix = [0, -1, 1, 0]
  const first = new Float32Array([1, 0])
  const result = runtime.metalRotateMat2Vec2(matrix, first)
  assert.equal(result, first, 'result aliases the input vector')
  assert.deepEqual(matrix, [0, -1, 1, 0], 'matrix argument is not mutated')
  assert.deepEqual(Array.from(first), [0, -1])

  // A non-finite matrix entry must not contaminate the untouched output channel.
  const partlyNaN = new Float32Array([1, 2])
  runtime.metalRotateMat2Vec2([Number.NaN, 0, 0, 1], partlyNaN)
  assert.ok(Number.isNaN(partlyNaN[0]), 'NaN matrix row poisons x')
  assert.equal(partlyNaN[1], 2, 'NaN matrix row leaves y untouched')

  // A zero matrix collapses both channels to signed zero rather than leaking
  // the previous contents of the destination.
  const zeroed = new Float32Array([7, 9])
  runtime.metalRotateMat2Vec2([0, 0, 0, 0], zeroed)
  assert.deepEqual(Array.from(zeroed), [0, 0])

  // The matrix is read-only even when the destination aliases it: the pooled
  // path can hand the same storage in as both, and the second channel must
  // still see the original matrix[1], not the value the first assignment wrote.
  const shared = new Float32Array([0, -1, 1, 0])
  const aliased = shared.subarray(1, 3)
  const aliasedOut = runtime.metalRotateMat2Vec2(shared, aliased)
  assert.equal(aliasedOut, aliased, 'aliased result still aliases the destination')
  assert.deepEqual(Array.from(aliased), [1, 1], 'aliased destination uses immutable coefficients')

  // Generalize the aliasing contract: for any matrix, writing through a window
  // that overlaps the coefficients must give the same bits as a fresh vector
  // holding the same operand, and must leave the untouched m0/m3 slots intact.
  const cases = [
    [0, -1, 1, 0],
    [0.6, -0.8, 0.8, 0.6],
    [2, -3, 4, 5],
    [-1, 0, 0, -1],
    [1e-7, 2, 3, 4],
  ]
  for (const matrix of cases) {
    const pool = Float32Array.from(matrix)
    const window = pool.subarray(1, 3)
    const fresh = Float32Array.from(window)
    runtime.metalRotateMat2Vec2(pool, window)
    runtime.metalRotateMat2Vec2(matrix, fresh)
    assert.equal(toBits(pool[1]), toBits(fresh[0]), `aliased x matches fresh x for [${matrix}]`)
    assert.equal(toBits(pool[2]), toBits(fresh[1]), `aliased y matches fresh y for [${matrix}]`)
    assert.equal(toBits(pool[0]), toBits(matrix[0]), `m0 survives aliased write for [${matrix}]`)
    assert.equal(toBits(pool[3]), toBits(matrix[3]), `m3 survives aliased write for [${matrix}]`)
  }

  // A destination that is a window into a larger buffer must write exactly its
  // two slots and leave the neighbours alone.
  const padded = Float32Array.from([5, 3, 4, 6])
  runtime.metalRotateMat2Vec2([0, -1, 1, 0], padded.subarray(1, 3))
  assert.deepEqual(Array.from(padded), [5, 4, -3, 6], 'windowed destination is bounded')

  // Coefficients and operands are narrowed to float32 before the multiply, so a
  // float64-typed destination and a float64 matrix tail agree on the same bits.
  const wide = new Float64Array([0.1, 0])
  runtime.metalRotateMat2Vec2([1, 0, 0, 1], wide)
  assert.ok(Object.is(wide[0], Math.fround(0.1)), 'f64 destination holds the f32 value')
  const tailMatrix = new Float32Array([1, 0])
  runtime.metalRotateMat2Vec2([0.1, 0, 0, 1], tailMatrix)
  assert.ok(Object.is(tailMatrix[0], Math.fround(0.1)), 'matrix coefficient is narrowed to f32')
})

test('cosine weight and rotation matrix hold their contract at boundaries', () => {
  const runtime = new GlslCpuRuntime()
  const weight = (value) => runtime.metalCosineWeight(value)
  const halfPi = Math.fround(Math.PI / 2)
  assert.equal(weight(0), 0)
  assert.equal(weight(-0), 0)
  assert.equal(weight(halfPi), 0.5, 'midpoint is exactly representable')
  assert.equal(weight(Math.fround(Math.PI)), 1)
  assert.ok(Number.isNaN(weight(Number.NaN)))
  assert.ok(Number.isNaN(weight(Number.POSITIVE_INFINITY)))
  let previous = -Infinity
  for (let i = 0; i <= 512; i += 1) {
    const current = weight(Math.fround((i / 512) * Math.PI))
    assert.ok(current >= previous, `weight monotone at sample ${i}`)
    assert.ok(current >= 0 && current <= 1, `weight bounded at sample ${i}`)
    previous = current
  }

  const identity = [1, 0, 0, 1]
  for (const value of [0.5, -0.25, 1e-7, 1e6, 0.1]) {
    const uv = new Float32Array([value, value])
    assert.equal(runtime.metalRotateMat2Vec2(identity, uv), uv, 'rotates in place')
    assert.equal(toBits(uv[0]), toBits(value))
    assert.equal(toBits(uv[1]), toBits(value))
  }
  const quarter = new Float32Array([1, 0])
  runtime.metalRotateMat2Vec2([0, -1, 1, 0], quarter)
  assert.deepEqual(Array.from(quarter), [0, -1])
  const reversed = new Float32Array([1, 0])
  runtime.metalRotateMat2Vec2([-1, 0, 0, -1], reversed)
  assert.deepEqual(Array.from(reversed), [-1, 0])
})

test('shaders 1 filter/rotate keeps identity and symmetry invariants across sizes', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
  const digest = (program, width, height) => createHash('sha256')
    .update(renderer.render(`search synth, filter\nshaders 1\n${program}.write(o0)`,
      { width, height, time: 0.25, seed: 1, oneShot: 'initial' }).toRgba8())
    .digest('hex')
  const rotated = (rotation, speed = 0) => `noise(seed: 1, ridges: true).rotate(rotation: ${rotation}, speed: ${speed})`
  for (const [width, height] of [[8, 8], [16, 16], [32, 32], [64, 64], [8, 16], [16, 8], [17, 13]]) {
    const label = `${width}x${height}`
    const plain = digest('noise(seed: 1, ridges: true)', width, height)
    assert.equal(digest(rotated(0), width, height), plain, `rotation 0 is identity ${label}`)
    assert.equal(digest(rotated(180), width, height), digest(rotated(-180), width, height), `angle 180 matches -180 ${label}`)
    assert.equal(digest(rotated(45, 1), width, height), digest(rotated(135), width, height), `speed 1 adds a quarter turn ${label}`)
    // Half turns and sign flips must not collapse into a single frame per size.
    const distinct = new Set([0, 45, 90, 135, 180].map((angle) => digest(rotated(angle), width, height)))
    assert.ok(distinct.size >= 4, `angles stay distinguishable at ${label}, got ${distinct.size}`)
  }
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
