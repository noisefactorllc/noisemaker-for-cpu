import assert from 'node:assert/strict'
import test from 'node:test'

import { Surface } from '../src/runtime/surface.js'
import { float16Truncate, quantizeTexture } from '../src/runtime/texture-format.js'

test('canonical half-float textures truncate pass outputs like reference WebGL attachments', () => {
  assert.equal(float16Truncate(0.1), 0.0999755859375)
  assert.equal(float16Truncate(-0.1), -0.0999755859375)

  const half = new Surface(1, 1, new Float32Array([0.1, 0.3333, 1.5, -0.25]))
  quantizeTexture(half, 'rgba16f')
  assert.deepEqual([...half.data], [0.0999755859375, 0.333251953125, 1.5, -0.25])

  const unorm = new Surface(1, 1, new Float32Array([0.1, 0.5, 2, -1]))
  quantizeTexture(unorm, 'rgba8unorm')
  assert.deepEqual([...unorm.toRgba8()], [26, 128, 255, 0])
})

test('rgba8unorm quantization is byte-exact across the whole 0..255 sweep', () => {
  // Sweeps every byte boundary, including the 254/255 rounding knee, so a future
  // change to the clamp/round order cannot silently shift a channel by one.
  for (let byte = 0; byte < 256; byte += 1) {
    const value = byte / 255
    const quantized = new Surface(1, 1, new Float32Array([value, value, value, value]))
    quantizeTexture(quantized, 'rgba8unorm')
    assert.deepEqual([...quantized.toRgba8()], [byte, byte, byte, byte], `byte ${byte}`)
    assert.equal(quantized.data[0], Math.fround(byte / 255), `fraction of byte ${byte}`)
  }
})

test('half-float truncation rounds toward zero at the subnormal and overflow boundaries', () => {
  // Largest half is 65504; anything above truncates down to it instead of saturating
  // to Infinity, and the smallest subnormal is 2 ** -24.
  assert.equal(float16Truncate(65504), 65504)
  assert.equal(float16Truncate(65519), 65504)
  assert.equal(float16Truncate(65520), 65504)
  assert.equal(float16Truncate(2 ** 16), 65504)
  assert.equal(float16Truncate(2 ** -24), 2 ** -24)
  assert.equal(float16Truncate(2 ** -25), 0)
  assert.equal(float16Truncate(-(2 ** -25)), -0)
  assert.ok(Number.isNaN(float16Truncate(NaN)))
  assert.equal(float16Truncate(Infinity), Infinity)
  assert.equal(float16Truncate(-Infinity), -Infinity)

  const surface = new Surface(1, 1, new Float32Array([65520, 2 ** -25, Infinity, -(2 ** -24)]))
  quantizeTexture(surface, 'rgba16float')
  assert.deepEqual([...surface.data], [65504, 0, Infinity, -(2 ** -24)])
})

test('rgba32f and rgba32float formats are an explicit quantization no-op', () => {
  // Captured post-construction (already float32-rounded) so the comparison below proves
  // quantizeTexture leaves the bits untouched without needing to predict rounding.
  const precise = new Surface(1, 1, new Float32Array([0.00001, 0.3333, 1.5, -0.25]))
  const before = [...precise.data]
  quantizeTexture(precise, 'rgba32f')
  assert.deepEqual([...precise.data], before)

  quantizeTexture(precise, 'rgba32float')
  assert.deepEqual([...precise.data], before)
})

test('rgba8unorm quantization clears NaN channels and stays finite and idempotent', () => {
  // A unorm attachment clamps to [0, 1]; NaN has no clamp ordering, so it must not
  // survive quantization and poison a later rgba16f/float32 pass.
  const nan = new Surface(1, 1, new Float32Array([NaN, NaN, NaN, NaN]))
  quantizeTexture(nan, 'rgba8unorm')
  assert.deepEqual([...nan.data], [0, 0, 0, 0])
  assert.deepEqual([...nan.toRgba8()], [0, 0, 0, 0])

  const infinities = new Surface(1, 1, new Float32Array([Infinity, -Infinity, 2, -NaN]))
  quantizeTexture(infinities, 'rgba8unorm')
  // Only finite values saturate: `+Infinity` is not a representable unorm color and must
  // agree with the byte exporters instead of quantizing to 1 while exporting to 0.
  assert.deepEqual([...infinities.data], [0, 0, 1, 0])

  // Every quantized channel is a finite in-range byte fraction, and re-quantizing an
  // already-quantized surface is a fixed point (so chained unorm passes are stable).
  for (const value of [NaN, Infinity, -Infinity, -1, -0, 0, 1e-9, 0.001, 0.5, 1, 2, 1 / 255, 254 / 255]) {
    const quantized = new Surface(1, 1, new Float32Array([value, value, value, value]))
    quantizeTexture(quantized, 'rgba8unorm')
    for (let channel = 0; channel < 4; channel += 1) {
      const channelValue = quantized.data[channel]
      assert.ok(Number.isFinite(channelValue), `channel ${channel} of ${value} is finite`)
      assert.ok(channelValue >= 0 && channelValue <= 1, `channel ${channel} of ${value} in range`)
    }
    const again = quantized.clone()
    quantizeTexture(again, 'rgba8unorm')
    assert.deepEqual([...again.data], [...quantized.data], `idempotent for ${value}`)
  }

  // For every input the quantized channel agrees with the byte conversion, so a
  // quantized pass output is interchangeable with an exported one. This includes
  // non-finite values, where a unorm attachment and the exporter must both clear.
  for (const value of [-Infinity, -1, -0, 0, 1e-9, 0.001, 0.5, 1, 2, Infinity, NaN, 1 / 255, 254 / 255]) {
    const quantized = new Surface(1, 1, new Float32Array([value, value, value, value]))
    quantizeTexture(quantized, 'rgba8unorm')
    const bytes = new Surface(1, 1, new Float32Array([value, value, value, value])).toRgba8()
    for (let channel = 0; channel < 4; channel += 1) {
      assert.equal(quantized.data[channel], Math.fround(bytes[channel] / 255), `channel ${channel} of ${value}`)
    }
  }
})
