import test from 'node:test'
import assert from 'node:assert/strict'

import { CpuRenderer, createDefaultRegistry, kernelFactories } from '../src/index.js'
import { GlslCpuRuntime } from '../src/csl/glsl-runtime.js'
import { canonicalKernelFactories } from '../src/effects/generated/canonical-kernels.js'

const NEWTON_KEY = 'synth/newton:newton'

test('synth/newton canonical kernel preserves upstream pin() barrier in df64 helpers', () => {
  const factory = canonicalKernelFactories[NEWTON_KEY]
  assert.equal(typeof factory, 'function')
  const source = factory.toString()

  assert.match(source, /function pin\s*\(x\)\s*\{\s*return uintBitsToFloat\(floatBitsToUint\(x\) \^ \(resolution\[0\] < 0\|0\)\);/)
  assert.match(source, /function df64_quick_two_sum[\s\S]*?var s = pin\(a \+ b\);[\s\S]*?var e = pin\(b - pin\(s - a\)\);/)
  assert.match(source, /function df64_two_sum[\s\S]*?var s = pin\(a \+ b\);[\s\S]*?var v = pin\(s - a\);[\s\S]*?var e = pin\(pin\(a - pin\(s - v\)\) \+ pin\(b - v\)\);/)
  assert.match(source, /function df64_two_prod[\s\S]*?var p = pin\(a \* b\);[\s\S]*?var ca = pin\(4097 \* a\);[\s\S]*?var ah = pin\(ca - pin\(ca - a\)\);/)
})

test('synth/newton pin() barrier rounds float64 intermediates to bit-exact float32 and retains df64 error terms', () => {
  const runtime = new GlslCpuRuntime({ width: 64, height: 64, time: 0, frame: 0, deltaTime: 0, seed: 1 })
  const { floatBitsToUint, uintBitsToFloat } = runtime.stdlib
  const resolution = new Float32Array([64, 64])
  const pin = (x) => uintBitsToFloat(floatBitsToUint(x) ^ (resolution[0] < 0 | 0))

  for (const value of [0, -0, 1, -1, 3.5, -3.5, 1e-7, -1e-7, 1e-38, -1e-38, 1e38, -1e38]) {
    assert.ok(Object.is(pin(value), Math.fround(value)), `pin(${value}) must match Math.fround bit-for-bit`)
  }

  const a = Math.fround(1.0)
  const b = Math.fround(1e-7)
  const quickHi = pin(a + b)
  const quickLo = pin(b - pin(quickHi - a))
  assert.notEqual(quickLo, 0, 'df64_quick_two_sum must preserve nonzero float32 rounding error')
  assert.ok(Math.abs((quickHi + quickLo) - (a + b)) < 1e-14)

  const twoHi = pin(a + b)
  const v = pin(twoHi - a)
  const twoLo = pin(pin(a - pin(twoHi - v)) + pin(b - v))
  assert.notEqual(twoLo, 0, 'df64_two_sum must preserve nonzero float32 rounding error')
  assert.ok(Math.abs((twoHi + twoLo) - (a + b)) < 1e-14)

  const x = Math.fround(Math.PI)
  const y = Math.fround(Math.E)
  const p = pin(x * y)
  const ca = pin(4097 * x)
  const ah = pin(ca - pin(ca - x))
  const al = pin(x - ah)
  const cb = pin(4097 * y)
  const bh = pin(cb - pin(cb - y))
  const bl = pin(y - bh)
  const prodLo = pin(pin(pin(pin(ah * bh) - p) + pin(ah * bl)) + pin(al * bh)) + pin(al * bl)
  assert.notEqual(prodLo, 0, 'df64_two_prod must preserve nonzero Veltkamp product error')
  assert.ok(Math.abs((p + prodLo) - (x * y)) < 1e-13)
})

test('synth/newton renders expected pin geometry and exercises preserved df64 precision at basin boundaries', () => {
  const registry = createDefaultRegistry()
  const renderer = new CpuRenderer({ registry, kernelFactories })

  const pinRender = renderer.render('search synth\nnewton(iterations: 30).write(o0)\nrender(o0)', {
    width: 64,
    height: 64,
    time: 0,
  })
  const pinRgba = pinRender.toRgba8()
  let nonzeroRgb = 0
  const uniqueColors = new Set()
  for (let i = 0; i < pinRgba.length; i += 4) {
    if (pinRgba[i] || pinRgba[i + 1] || pinRgba[i + 2]) nonzeroRgb += 1
    uniqueColors.add((pinRgba[i] << 16) | (pinRgba[i + 1] << 8) | pinRgba[i + 2])
    assert.equal(pinRgba[i + 3], 255)
  }
  assert.equal(nonzeroRgb, 3718)
  assert.equal(uniqueColors.size, 243)

  // Verify the pinned kernel diverges from an unpinned float64 kernel on a
  // sensitive Julia basin boundary where unpinned df64 collapses lo to zero.
  const pinnedSource = canonicalKernelFactories[NEWTON_KEY].toString()
  const unpinnedSource = pinnedSource.replace(
    /function pin\s*\(x\)\s*\{[^}]*\}/,
    'function pin (x) { return x; }',
  )
  assert.notEqual(unpinnedSource, pinnedSource)
  const unpinnedFactory = new Function(`return (${unpinnedSource})`)()
  const unpinnedRenderer = new CpuRenderer({
    registry,
    kernelFactories: { ...kernelFactories, [NEWTON_KEY]: unpinnedFactory },
  })

  const boundaryDsl = 'search synth\nnewton(iterations: 80, poi: 0, centerX: -0.7937005259840998, centerY: 0, zoomDepth: 2, zoomSpeed: 0, outputMode: 2).write(o0)\nrender(o0)'
  const pinnedBoundary = renderer.render(boundaryDsl, { width: 32, height: 32, time: 0 }).toRgba8()
  const unpinnedBoundary = unpinnedRenderer.render(boundaryDsl, { width: 32, height: 32, time: 0 }).toRgba8()
  let maxDiff = 0
  for (let i = 0; i < pinnedBoundary.length; i += 1) {
    maxDiff = Math.max(maxDiff, Math.abs(pinnedBoundary[i] - unpinnedBoundary[i]))
  }
  assert.ok(maxDiff > 0, 'pinned df64 error preservation must measurably affect sensitive basin boundaries')
})

test('synth/newton pin() is bit-exact with Math.fround across NaN, infinities, signed zero and subnormals', () => {
  const runtime = new GlslCpuRuntime({ width: 64, height: 64, time: 0, frame: 0, deltaTime: 0, seed: 1 })
  const { floatBitsToUint, uintBitsToFloat } = runtime.stdlib
  const bits = (value) => floatBitsToUint(value) >>> 0
  const resolution = new Float32Array([64, 64])
  const pin = (x) => uintBitsToFloat(floatBitsToUint(x) ^ (resolution[0] < 0 | 0))

  const extremes = [
    NaN, Infinity, -Infinity, 0, -0, 1.401298464324817e-45, -1.401298464324817e-45,
    1.1754943508222875e-38, 3.4028234663852886e38, -3.4028234663852886e38,
    1.7976931348623157e308, -1.7976931348623157e308, Number.MIN_VALUE, Number.MAX_VALUE,
  ]
  for (const value of extremes) {
    assert.equal(bits(pin(value)), bits(Math.fround(value)), `pin(${value}) must match Math.fround bits`)
  }

  // Signed zero is preserved, not folded to +0.
  assert.equal(bits(pin(-0)), 0x80000000)
  assert.equal(bits(pin(0)), 0)
  // NaN payload is canonicalized rather than dropped to a number.
  assert.ok(Number.isNaN(pin(NaN)))
  // Float64 overflow saturates to +Infinity exactly as Math.fround does.
  assert.equal(pin(1.7976931348623157e308), Infinity)

  // A deterministic pseudo-random sweep must never disagree with Math.fround.
  let state = 0x9e3779b9
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  let mismatches = 0
  for (let i = 0; i < 2000; i += 1) {
    const value = (next() * 2 - 1) * 2 ** (Math.floor(next() * 200) - 100)
    if (bits(pin(value)) !== bits(Math.fround(value))) mismatches += 1
  }
  assert.equal(mismatches, 0)
})

test('synth/newton pin() keeps the upstream XOR barrier active while resolution[0] is positive', () => {
  const runtime = new GlslCpuRuntime({ width: 8, height: 8, time: 0, frame: 0, deltaTime: 0, seed: 1 })
  const { floatBitsToUint, uintBitsToFloat } = runtime.stdlib
  const bits = (value) => floatBitsToUint(value) >>> 0
  const pinWith = (resolutionWidth, x) =>
    uintBitsToFloat(floatBitsToUint(x) ^ (resolutionWidth < 0 | 0))

  // Positive width: the XOR term is 0, so pin() must be a pure float32 round.
  for (const width of [1, 8, 64, 4096]) {
    assert.equal(bits(pinWith(width, 1)), 0x3f800000)
    assert.equal(bits(pinWith(width, Math.PI)), bits(Math.fround(Math.PI)))
  }

  // Negative width flips the low mantissa bit (the -0|0 quirk), proving the
  // barrier is a real bit operation and not an identity function.
  assert.equal(bits(pinWith(-64, 1)), 0x3f800001)
  assert.equal(bits(pinWith(-64, -1)), 0xbf800001)
  assert.equal(bits(pinWith(-64, -0)), 0x80000001)
  assert.notEqual(bits(pinWith(-64, 1)), bits(pinWith(64, 1)))
})

test('synth/newton df64 helpers are exact for normal-range products and additive inverses', () => {
  const runtime = new GlslCpuRuntime({ width: 64, height: 64, time: 0, frame: 0, deltaTime: 0, seed: 1 })
  const { floatBitsToUint, uintBitsToFloat } = runtime.stdlib
  const pin = (x) => uintBitsToFloat(floatBitsToUint(x) ^ 0)
  const fround = Math.fround

  const twoSum = (a, b) => {
    const s = pin(a + b)
    const v = pin(s - a)
    return [s, pin(pin(a - pin(s - v)) + pin(b - v))]
  }
  const quickTwoSum = (a, b) => {
    const s = pin(a + b)
    return [s, pin(b - pin(s - a))]
  }
  const twoProd = (a, b) => {
    const p = pin(a * b)
    const ca = pin(4097 * a)
    const ah = pin(ca - pin(ca - a))
    const al = pin(a - ah)
    const cb = pin(4097 * b)
    const bh = pin(cb - pin(cb - b))
    const bl = pin(b - bh)
    const e = pin(pin(pin(pin(ah * bh) - p) + pin(ah * bl)) + pin(al * bh)) + pin(al * bl)
    return [p, e]
  }

  // Degenerate sums collapse to an exact zero with no phantom error term.
  for (const [a, b] of [[1, -1], [0, 0], [-0, 0], [0, -0], [1, 0], [0, 1]]) {
    const [hi, lo] = twoSum(fround(a), fround(b))
    assert.equal(hi + lo, a + b)
    assert.ok(lo === 0 || (a === 0 && b === 0), `two_sum(${a}, ${b}) must not invent error`)
  }
  const [cancelHi, cancelLo] = twoSum(1, -1)
  assert.ok(Object.is(cancelHi, 0), 'two_sum(1, -1) high word must be +0')
  assert.ok(Object.is(cancelLo, 0), 'two_sum(1, -1) low word must be +0')

  // quick_two_sum requires |a| >= |b|; the pair must still reconstruct exactly
  // and the low word must carry the rounding remainder.
  const [quickHi, quickLo] = quickTwoSum(1, fround(1e-7))
  assert.equal(quickHi, fround(1 + fround(1e-7)))
  assert.equal(quickHi + quickLo, 1 + fround(1e-7))
  assert.notEqual(quickLo, 0)

  // Deterministic sweep: two_sum and two_prod must reconstruct the exact
  // double-precision result for normal-range float32 operands.
  let state = 0x2545f491
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  const MIN_NORMAL = 1.1754943508222875e-38
  const MAX_FLOAT = fround(3.4028234663852886e38)
  let sumChecked = 0
  let prodChecked = 0
  for (let i = 0; i < 4000; i += 1) {
    const a = fround((next() * 2 - 1) * 2 ** (Math.floor(next() * 40) - 20))
    const b = fround((next() * 2 - 1) * 2 ** (Math.floor(next() * 40) - 20))
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue

    const [sumHi, sumLo] = twoSum(a, b)
    assert.equal(sumHi + sumLo, a + b, `two_sum exactness for (${a}, ${b})`)
    sumChecked += 1

    if (a === 0 || b === 0) continue
    const product = a * b
    if (Math.max(Math.abs(a), Math.abs(b)) * 4097 >= MAX_FLOAT) continue
    if (Math.abs(product) < MIN_NORMAL) continue
    const [prodHi, prodLo] = twoProd(a, b)
    assert.equal(prodHi + prodLo, product, `two_prod exactness for (${a}, ${b})`)
    prodChecked += 1
  }
  assert.ok(sumChecked > 3000, `expected a large two_sum sample, got ${sumChecked}`)
  assert.ok(prodChecked > 3000, `expected a large two_prod sample, got ${prodChecked}`)

  // Overflow of the 4097*a split is the documented Veltkamp limit: the high
  // word is still the correctly rounded float32 product, the low word is NaN.
  // 8.4e34 * 4097 exceeds Float32 range while 8.4e34 * 1 stays finite.
  const [overflowHi, overflowLo] = twoProd(fround(8.4e34), 1)
  assert.equal(overflowHi, fround(8.4e34))
  assert.ok(Number.isNaN(overflowLo), 'split overflow must surface as NaN, not silent garbage')
  // Just below the split limit the low word stays finite and zero.
  const [edgeHi, edgeLo] = twoProd(fround(8.2e34), 1)
  assert.equal(edgeHi, fround(8.2e34))
  assert.equal(edgeLo, 0)
  // Subnormal products lose the exact low word; they must stay finite.
  const [subHi, subLo] = twoProd(fround(1e-20), fround(1e-20))
  assert.ok(Number.isFinite(subHi) && Number.isFinite(subLo))
})

test('synth/newton renders deterministically and stays finite at degenerate and boundary settings', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
  const program = (settings) => `search synth\nnewton(${settings}).write(o0)\nrender(o0)`
  const render = (settings, width, height, time = 0) =>
    renderer.render(program(settings), { width, height, time })

  const assertFiniteOpaque = (label, result) => {
    const { data } = result.surface
    for (let i = 0; i < data.length; i += 4) {
      for (let channel = 0; channel < 3; channel += 1) {
        const value = data[i + channel]
        assert.ok(Number.isFinite(value), `${label}: channel ${channel} at pixel ${i / 4} must be finite`)
        assert.ok(value >= 0 && value <= 1, `${label}: channel ${channel} must stay in [0, 1], got ${value}`)
      }
      assert.equal(data[i + 3], 1, `${label}: alpha at pixel ${i / 4} must be opaque`)
    }
  }

  // Degenerate iteration budgets must not throw or emit NaN/Inf.
  for (const iterations of [0, -5, 1]) {
    assertFiniteOpaque(`iterations ${iterations}`, render(`iterations: ${iterations}`, 8, 8))
  }

  // Boundary slider values and out-of-range ints must be clamped, not crash.
  const boundaries = [
    'iterations: 40, tolerance: 0',
    'iterations: 40, tolerance: -1',
    'iterations: 40, relaxation: 0.5',
    'iterations: 40, relaxation: 2',
    'iterations: 20, poi: 0, degree: 3',
    'iterations: 20, poi: 0, degree: 8',
    'iterations: 20, poi: 0, degree: 99',
    'iterations: 20, poi: 99',
    'iterations: 20, outputMode: 99',
    'iterations: 60, poi: 2, zoomDepth: 40',
    'iterations: 20, rotation: 1000000',
    'iterations: 20, centerX: -3, centerY: 3',
  ]
  for (const settings of boundaries) {
    assertFiniteOpaque(settings, render(settings, 8, 8))
  }

  // 1x1 and single-row / single-column strips are valid surfaces.
  for (const [width, height] of [[1, 1], [1, 8], [8, 1]]) {
    const result = render('iterations: 30', width, height)
    assert.equal(result.width, width)
    assert.equal(result.height, height)
    assert.equal(result.toRgba8().length, width * height * 4)
    assertFiniteOpaque(`${width}x${height}`, result)
  }

  // Zero and negative dimensions are rejected before any pixel work happens.
  for (const [width, height] of [[0, 8], [8, 0], [-4, 8]]) {
    assert.throws(() => render('iterations: 20', width, height), RangeError)
  }

  // Integer DSL arguments outside the exact-int window are rejected.
  assert.throws(() => render('iterations: 16777216', 2, 2), (error) => error.code === 'S016')
  assert.equal(render('iterations: 16777215', 1, 1).width, 1)

  // Byte-for-byte determinism, including across an interleaved render.
  const first = Buffer.from(render('iterations: 30, poi: 1', 16, 16).toRgba8())
  render('iterations: 5, poi: 2, invert: 1', 9, 7)
  const second = Buffer.from(render('iterations: 30, poi: 1', 16, 16).toRgba8())
  assert.equal(Buffer.compare(first, second), 0)

  // With zoomSpeed 0 the image is a pure function of resolution, not time.
  const atZero = Buffer.from(render('iterations: 30', 16, 16, 0).toRgba8())
  const atLater = Buffer.from(render('iterations: 30', 16, 16, 7.25).toRgba8())
  assert.equal(Buffer.compare(atZero, atLater), 0)

  // An empty iteration budget still produces a non-trivial image.
  assert.notEqual(Buffer.compare(atZero, Buffer.from(render('iterations: 0', 16, 16).toRgba8())), 0)
})

test('synth/newton rootIndex output quantizes to exactly k/degree and invert is a complement', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
  const program = (settings) => `search synth\nnewton(${settings}).write(o0)\nrender(o0)`

  // poi 0 keeps `degree` under user control; rootIndex emits k/degree for k in [0, degree).
  for (const degree of [3, 5, 8]) {
    const sobel = renderer.render(
      program(`iterations: 40, poi: 0, degree: ${degree}, outputMode: 1`),
      { width: 8, height: 8, time: 0 },
    ).toRgba8()
    const expected = new Set()
    for (let k = 0; k < degree; k += 1) expected.add(Math.round((255 * k) / degree))
    const observed = new Set()
    for (let i = 0; i < sobel.length; i += 4) observed.add(sobel[i])
    for (const value of observed) {
      assert.ok(expected.has(value), `degree ${degree}: byte ${value} is not one of ${[...expected].join(',')}`)
    }
    assert.ok(observed.size >= 2, `degree ${degree}: expected multiple distinct root colors, got ${observed.size}`)
  }

  // invert must complement the default (blended) output within one byte and
  // must never emit a byte outside [0, 255].
  const plain = renderer.render(program('iterations: 30'), { width: 16, height: 16, time: 0 }).toRgba8()
  const inverted = renderer.render(program('iterations: 30, invert: 1'), { width: 16, height: 16, time: 0 }).toRgba8()
  assert.equal(plain.length, inverted.length)
  for (let i = 0; i < plain.length; i += 4) {
    assert.ok(Math.abs(255 - plain[i] - inverted[i]) <= 1, `pixel ${i / 4} must be complemented, got ${plain[i]} vs ${inverted[i]}`)
  }
})
