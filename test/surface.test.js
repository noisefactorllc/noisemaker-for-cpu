import test from 'node:test'
import assert from 'node:assert/strict'

import { Surface } from '../src/runtime/surface.js'
import { RenderResult } from '../src/runtime/render-result.js'

test('Surface stores linear float RGBA and clamps byte output', () => {
  const surface = new Surface(1, 1)
  surface.data.set([-0.2, 0.5, 1.5, Number.NaN])

  assert.deepEqual([...surface.toRgba8()], [0, 128, 255, 0])
})

test('Surface validates dimensions and input length', () => {
  assert.throws(() => new Surface(0, 1), /positive integer/)
  assert.throws(() => new Surface(1, 1, new Float32Array(3)), /length 4/)
})

test('Surface rejects unsafe and oversized allocations before constructing typed arrays', () => {
  assert.throws(() => new Surface(Number.MAX_SAFE_INTEGER + 1, 2), /safe integer/)
  assert.throws(() => new Surface(4097, 4096), /16,777,216 pixel limit/)
  assert.throws(() => Surface.fromRgba8(4097, 4096, new Uint8Array(4)), /16,777,216 pixel limit/)
})

test('Surface clone, clear, and RGBA byte conversion are independent', () => {
  const original = Surface.fromRgba8(1, 1, Uint8Array.of(255, 128, 0, 64))
  const copy = original.clone()
  copy.clear([0.25, 0.5, 0.75, 1])

  assert.deepEqual([...original.toRgba8()], [255, 128, 0, 64])
  assert.deepEqual([...copy.toRgba8()], [64, 128, 191, 255])
})

test('Surface clamp boundaries round-trip every byte value', () => {
  const bytes = Uint8Array.from({ length: 256 * 4 }, (_, index) => index % 256)
  const surface = Surface.fromRgba8(16, 16, bytes)
  assert.deepEqual([...surface.toRgba8()], [...bytes])
  assert.equal(surface.data[1], Math.fround(1 / 255))
  assert.deepEqual([...new Surface(1, 1).clear([Number.POSITIVE_INFINITY, 2, -1, Number.NaN]).toRgba8()], [0, 255, 0, 0])
})

test('Surface accepts the exact pixel-limit boundary and rejects one past it', () => {
  const edge = new Surface(4096, 4096)
  assert.equal(edge.data.length, 16_777_216 * 4)
  assert.throws(() => new Surface(16_777_216, 2), /pixel limit/)
})

test('Surface.toRgba8 validates the caller-supplied target buffer', () => {
  const surface = new Surface(1, 2)
  assert.throws(() => surface.toRgba8(new Uint8Array(2)), /target must have length 8/)
  assert.throws(() => surface.toRgba8([0, 0, 0, 0, 0, 0, 0, 0]), /target must be a Uint8Array/)
  const target = new Uint8Array(8)
  assert.equal(surface.toRgba8(target), target)
})

test('RenderResult rejects frames that are not surface-compatible', () => {
  assert.throws(() => new RenderResult(null), /Surface-compatible/)
  assert.throws(() => new RenderResult({ width: 1, height: 1 }), /Surface-compatible/)
})

test('RenderResult rejects non-positive and unsafe extents instead of failing later', () => {
  const frame = (width, height) => ({ width, height, toRgba8: () => new Uint8Array(4) })
  assert.throws(() => new RenderResult(frame(-1, 1)), /Surface-compatible/)
  assert.throws(() => new RenderResult(frame(0, 1)), /Surface-compatible/)
  assert.throws(() => new RenderResult(frame(1, 2 ** 53)), /Surface-compatible/)
})

test('RenderResult freezes stats and applies documented metadata defaults', () => {
  const result = new RenderResult(new Surface(1, 1), { stats: { rows: 3 } })
  assert.equal(Object.isFrozen(result.stats), true)
  assert.deepEqual({ ...result.stats }, { rows: 3 })
  assert.equal(result.elapsedMs, 0)
  assert.equal(result.seed, 1)
  assert.equal(result.time, 0)
  assert.equal(result.gamut, null)
  assert.equal(result.shaders, null)
  assert.equal(result.shadersEdition, null)
})

test('RenderResult exposes the surface and stable metadata', () => {
  const surface = new Surface(2, 3)
  const result = new RenderResult(surface, { elapsedMs: 12.5, seed: 7, time: 0.25 })

  assert.equal(result.width, 2)
  assert.equal(result.height, 3)
  assert.equal(result.elapsedMs, 12.5)
  assert.equal(result.seed, 7)
  assert.equal(result.time, 0.25)
  assert.equal(result.toRgba8().length, 24)
})
