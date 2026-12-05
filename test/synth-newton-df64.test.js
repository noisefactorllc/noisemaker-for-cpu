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
