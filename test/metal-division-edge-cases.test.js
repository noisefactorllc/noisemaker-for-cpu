// Pure-CPU edge cases for the Metal float-division emulation, kept separate
// from test/metal-division.test.js so the capture fixtures stay untouched.
import assert from 'node:assert/strict'
import test from 'node:test'

import { decodeReciprocalDeviations, metalDivide, metalReciprocal } from '../src/csl/metal-division.js'
import { METAL_RECIPROCAL } from '../src/csl/metal-reciprocal-data.js'

const F32 = Math.fround
const MIN_NORMAL = 1.1754943508222875e-38
const MAX_FLOAT = 3.4028234663852886e38
const scratch = new Float32Array(1)
const scratchBits = new Uint32Array(scratch.buffer)
const fromBits = (bits) => {
  scratchBits[0] = bits >>> 0
  return scratch[0]
}
const toBits = (value) => {
  scratch[0] = value
  return scratchBits[0]
}
const mantissaOf = (value) => toBits(value) & 0x7fffff

test('a subnormal divisor flushes, so its reciprocal is an infinity', () => {
  // Math.fround(1e-38) is 9.9999993e-39, which is subnormal and so flushes to
  // zero; the reciprocal of a flushed zero is an infinity. The exact value
  // 1 / 1e-38 is about 1e38, well inside the float32 maximum, so this is a
  // flush rather than an overflow.
  assert.ok(F32(1e-38) !== 0 && Math.abs(F32(1e-38)) < MIN_NORMAL, 'the divisor is subnormal')
  assert.ok(1 / 1e-38 < MAX_FLOAT, 'the exact reciprocal fits a float32')
  assert.equal(metalReciprocal(2e-38), 4.999999840142846e37)
  assert.equal(metalReciprocal(1e-38), Infinity)
  assert.equal(metalReciprocal(-1e-38), -Infinity)
  // A one-bit subnormal takes the same flush path.
  assert.equal(metalReciprocal(fromBits(1)), Infinity)
  assert.equal(metalReciprocal(fromBits(0x80000001)), -Infinity)
  // The smallest finite reciprocal, 1 / MIN_NORMAL, must survive the flush guard.
  assert.equal(metalReciprocal(MIN_NORMAL), 8.507059173023462e37)
  assert.ok(toBits(metalReciprocal(MIN_NORMAL)) < 0x7f800000, 'still a finite float32')
})

test('a divisor that rounds up to infinity reciprocates to a signed zero', () => {
  // 3.5e38 is finite in float64 but past the float32 maximum, so the float32
  // divisor is an infinity. Scaling the exact reciprocal instead would leave a
  // subnormal near 1e-39, which the caller would then multiply by.
  assert.equal(F32(3.5e38), Infinity, 'the divisor genuinely overflows to infinity')
  assert.ok(Object.is(metalReciprocal(3.5e38), 0))
  assert.ok(Object.is(metalReciprocal(-3.5e38), -0))
  assert.ok(Object.is(metalReciprocal(Infinity), 0))
  assert.ok(Object.is(metalReciprocal(-Infinity), -0))
  assert.ok(Object.is(metalDivide(1e38, 1e39), 0), 'a flushed divisor gives a zero quotient')
  assert.ok(Object.is(metalDivide(-1e38, 1e39), -0))
  assert.ok(Object.is(metalDivide(1, 1e39), 0))
  assert.ok(Number.isNaN(metalDivide(1e38, NaN)))
  // A NaN exponent is all ones too; it must stay NaN rather than read as zero.
  assert.ok(Number.isNaN(metalReciprocal(NaN)))
})

test('infinity and NaN operands keep the GPU sign and NaN rules', () => {
  assert.ok(Number.isNaN(metalDivide(Infinity, Infinity)))
  assert.ok(Number.isNaN(metalDivide(0, 0)))
  assert.ok(Number.isNaN(metalDivide(0, -0)))
  assert.equal(metalDivide(Infinity, 0), Infinity)
  assert.equal(metalDivide(Infinity, -0), -Infinity)
  for (const [a, b] of [[NaN, 2], [2, NaN], [NaN, NaN]]) assert.ok(Number.isNaN(metalDivide(a, b)))
  // The quotient stays an unrounded float64 value by contract; only its float32
  // view is an infinity, because 1 / MIN_NORMAL overflows the float32 range.
  assert.equal(F32(metalDivide(MAX_FLOAT, MIN_NORMAL)), Infinity)
  assert.ok(Number.isFinite(metalDivide(MAX_FLOAT, MIN_NORMAL)))
})

test('subnormal inputs and quotients flush to a signed zero', () => {
  assert.equal(metalDivide(MIN_NORMAL, 4), 0)
  assert.ok(Object.is(metalDivide(MIN_NORMAL, 4), 0))
  assert.ok(Object.is(metalDivide(-MIN_NORMAL, 4), -0))
  // Subnormal inputs are flushed before the reciprocal is taken.
  assert.equal(metalDivide(1, fromBits(0x00000001)), Infinity)
  assert.equal(metalDivide(fromBits(0x007fffff), 1), 0)
})

test('division keeps the unrounded float64 product of the two float32 values', () => {
  const reciprocal = metalReciprocal(41)
  // 41 is a mantissa whose hardware reciprocal is one ulp above 1 / 41.
  assert.equal(toBits(reciprocal), toBits(1 / 41) + 1)
  // A dividend of 1 makes the product exact, so it equals the reciprocal.
  assert.equal(metalDivide(1, 41), reciprocal)
  assert.equal(metalDivide(3, 41), 3 * reciprocal)
  assert.notEqual(metalDivide(3, 41), F32(metalDivide(3, 41)), 'the product is left unrounded')
})

test('the deviation cache cannot be corrupted by a decoded table', () => {
  const first = decodeReciprocalDeviations()
  const second = decodeReciprocalDeviations()
  assert.notEqual(first, second, 'each decode returns a fresh array')
  // The value 41 has mantissa 2359296, which deviates; the value 23 does not.
  assert.equal((first[mantissaOf(41) >> 3] >> (mantissaOf(41) & 7)) & 1, 1)
  assert.equal((second[mantissaOf(23) >> 3] >> (mantissaOf(23) & 7)) & 1, 0)
  const before = toBits(metalReciprocal(41))
  first.fill(0xff)
  assert.equal(toBits(metalReciprocal(41)), before)
})

test('a malformed data row is rejected with a named error, not a decoder crash', () => {
  for (const data of [null, {}, { bits: 42 }, { bits: null }, 'bits']) {
    assert.throws(() => decodeReciprocalDeviations(data), {
      name: 'TypeError',
      message: /Metal reciprocal data is corrupt: bits must be a base64 string/,
    })
  }
  assert.doesNotThrow(() => decodeReciprocalDeviations(METAL_RECIPROCAL))
  // Widening the band adds bits the stream does not carry.
  assert.throws(() => decodeReciprocalDeviations({ ...METAL_RECIPROCAL, bandHigh: 1 }), /corrupt/)
  // A row whose deviation totals disagree with the bits is rejected too.
  assert.throws(() => decodeReciprocalDeviations({ ...METAL_RECIPROCAL, positiveDeviations: 0 }), /corrupt/)
})

test('a non-base64 bitstream is reported as corrupt data', () => {
  for (const bits of ['!!!!', 'A===', 'not base64!']) {
    assert.throws(() => decodeReciprocalDeviations({ ...METAL_RECIPROCAL, bits }), {
      name: 'Error',
      message: /Metal reciprocal data is corrupt: bits are not base64/,
    })
  }
})

test('an out-of-range band length is rejected before any unpacking', () => {
  for (const bandBits of [1 << 24, 1 << 30, NaN, 1.5, -1]) {
    assert.throws(() => decodeReciprocalDeviations({ ...METAL_RECIPROCAL, bandBits }), {
      name: 'Error',
      message: /Metal reciprocal data is corrupt: bandBits is out of range/,
    })
  }
  // A polluted Object.prototype cannot supply metadata for a partial row, so
  // such a row fails instead of unpacking with inherited numbers.
  Object.prototype.bandBits = 5
  try {
    assert.throws(() => decodeReciprocalDeviations({ bits: METAL_RECIPROCAL.bits }), /corrupt/)
    assert.doesNotThrow(() => decodeReciprocalDeviations(), 'the complete capture still decodes')
  } finally {
    delete Object.prototype.bandBits
  }
})
