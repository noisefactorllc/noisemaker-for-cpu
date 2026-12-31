// Guards for the invariant rows of src/csl/metal-reciprocal-data.js.
//
// The module is a generated, frozen M4 capture, and no code in src/ re-derives
// its band limits, bit count, deviation totals, pad bits or table hash from the
// exported stream: decodeReciprocalDeviations reads the rows back by
// comparison and sums the two totals into one count. A re-minted capture with a
// wrong row would therefore keep decoding, so each row is pinned here to a
// quantity recomputed from the exported bits.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import { decodeReciprocalDeviations } from '../src/csl/metal-division.js'
import { METAL_RECIPROCAL } from '../src/csl/metal-reciprocal-data.js'
import { inReciprocalBand, reciprocalGridPosition } from '../src/csl/metal-reciprocal-grid.js'

const MANTISSAS = 1 << 23
const stream = () => Uint8Array.from(Buffer.from(METAL_RECIPROCAL.bits.replace(/\s+/g, ''), 'base64'))
const base64Lines = METAL_RECIPROCAL.bits.split('\n').filter((line) => line.length > 0)

function setBits(bytes) {
  let bits = 0
  for (const byte of bytes) for (let value = byte; value !== 0; value >>= 1) bits += value & 1
  return bits
}

// Walk the band the way the decoder does, so the bit order is checked too.
function walk() {
  const bytes = stream()
  let bandBits = 0
  let up = 0
  let down = 0
  const table = new Uint8Array(MANTISSAS >> 2)
  for (let mantissa = 1; mantissa < MANTISSAS; mantissa += 1) {
    if (!inReciprocalBand(mantissa, METAL_RECIPROCAL)) continue
    if ((bytes[bandBits >> 3] >> (bandBits & 7)) & 1) {
      const raised = reciprocalGridPosition(mantissa) < 0.5
      if (raised) up += 1
      else down += 1
      table[mantissa >> 2] |= (raised ? 1 : 2) << ((mantissa & 3) * 2)
    }
    bandBits += 1
  }
  return { bandBits, up, down, table }
}

test('the module and its capture record are frozen, with no extra rows', () => {
  assert.ok(Object.isFrozen(METAL_RECIPROCAL), 'the row set is frozen')
  assert.ok(Object.isFrozen(METAL_RECIPROCAL.capture), 'the capture record is frozen')
  assert.deepEqual(Object.keys(METAL_RECIPROCAL).sort(), [
    'bandBits', 'bandHigh', 'bandLow', 'bits',
    'capture', 'negativeDeviations', 'positiveDeviations', 'tableSha256',
  ])
  // The float32 reciprocal depends on these rows for every division, so a
  // caller that mutates one in place would change the authority silently.
  for (const [row, value] of [['bandLow', 0.3], ['bandHigh', 0.9], ['bandBits', 8], ['bits', 'AAAA']]) {
    assert.throws(() => { METAL_RECIPROCAL[row] = value }, TypeError, row)
  }
  assert.throws(() => { METAL_RECIPROCAL.capture.host = 'elsewhere' }, TypeError)
  assert.throws(() => { delete METAL_RECIPROCAL.tableSha256 }, TypeError)
  assert.deepEqual([METAL_RECIPROCAL.bandLow, METAL_RECIPROCAL.bandHigh], [0.28, 0.71])
  assert.equal(METAL_RECIPROCAL.capture.host, 'Apple M4 Mac')
})

test('the capture record is dated, revision-pinned and names the renderer', () => {
  const { capture } = METAL_RECIPROCAL
  assert.match(capture.authorityRevision, /^[0-9a-f]{40}$/, 'a full upstream commit id')
  assert.match(capture.capturedAt, /^\d{4}-\d{2}-\d{2}$/, 'an ISO calendar date')
  assert.equal(new Date(`${capture.capturedAt}T00:00:00Z`).toISOString().slice(0, 10), capture.capturedAt,
    'the recorded day is a real one')
  assert.match(capture.gpu, /Metal Renderer: Apple M4/, 'the measured device')
  assert.match(capture.browser, /HeadlessChrome \d+\.\d+\.\d+\.\d+ \(--use-angle=metal\)/)
  for (const field of ['host', 'os']) assert.equal(typeof capture[field], 'string', field)
  for (const field of ['host', 'os', 'gpu', 'browser']) assert.ok(capture[field].trim().length > 0, field)
})

test('the band limits are grid positions in order and select exactly bandBits mantissas', () => {
  const { bandLow, bandHigh, bandBits } = METAL_RECIPROCAL
  for (const [name, value] of [['bandLow', bandLow], ['bandHigh', bandHigh]]) {
    assert.equal(typeof value, 'number', name)
    assert.ok(Number.isFinite(value), `${name} is finite`)
    assert.ok(value >= 0 && value <= 1, `${name} is a grid position`)
  }
  assert.ok(bandLow < bandHigh, 'the band has width')
  assert.ok(Number.isInteger(bandBits) && bandBits > 0 && bandBits <= MANTISSAS, 'bandBits counts mantissas')
  // bandBits is written from the same limits in the generator; a re-minted edge
  // with one changed limit shifts this count without touching the stream.
  const { bandBits: selected } = walk()
  assert.equal(selected, bandBits, 'the limits select bandBits mantissas')
  assert.ok(selected < MANTISSAS, 'the band is a proper subset of the grid')
})

test('the stream is 120-column base64 that decodes to the exact padded length', () => {
  const { bits, bandBits } = METAL_RECIPROCAL
  assert.ok(bits.startsWith('\n') && bits.endsWith('\n'), 'the literal is a wrapped block')
  assert.ok(base64Lines.length > 1, 'the stream is wrapped')
  for (const [index, line] of base64Lines.entries()) {
    assert.ok(line.length <= 120, `line ${index} is 120 columns or less`)
    assert.match(line, /^[A-Za-z0-9+/]+={0,2}$/, `line ${index} is base64`)
  }
  for (const line of base64Lines.slice(0, -1)) assert.equal(line.length, 120, 'only the last line is short')
  assert.equal(bits, bits.replace(/[ \t\r]+/g, ''), 'no stray indentation')
  const bytes = stream()
  assert.equal(bytes.length, (bandBits + 7) >> 3, 'the stream is zero-padded to a byte')
  assert.equal(setBits(bytes), METAL_RECIPROCAL.positiveDeviations + METAL_RECIPROCAL.negativeDeviations,
    'every set bit is one accounted deviation')
})

test('the pad bits past the last band bit are clear and cannot hide a deviation', () => {
  const bytes = stream()
  const padBits = bytes.length * 8 - METAL_RECIPROCAL.bandBits
  assert.equal(padBits, 7, '3,607,761 bits leave seven pad bits')
  const padMask = (0xff << (8 - padBits)) & 0xff
  assert.equal(bytes[bytes.length - 1] & padMask, 0, 'the generator writes zero pad bits')
  // The decoder's loop never reaches these bits and the totals cannot see them,
  // so the pad row is the one place a deviation could hide without a count.
  const padded = Uint8Array.from(bytes)
  padded[padded.length - 1] |= 0x80
  assert.notEqual(setBits(padded), METAL_RECIPROCAL.positiveDeviations + METAL_RECIPROCAL.negativeDeviations,
    'a set pad bit would break the total')
})

test('the decoder rejects a stream whose pad bits are set', () => {
  // 3,607,761 band bits leave seven pad bits in the last byte. The walk stops at
  // bandBits and the totals only count set data bits, so a stream with a pad bit
  // set decodes to exactly the captured table and no row disagrees: the decoder
  // would accept a bitstream the generator cannot produce. Pin the pad row.
  const bytes = stream()
  const padBits = bytes.length * 8 - METAL_RECIPROCAL.bandBits
  assert.equal(padBits, 7, 'seven pad bits in the last byte')
  for (const pad of [0x80, 0x02, 0xff]) {
    const padded = Uint8Array.from(bytes)
    padded[padded.length - 1] |= pad
    assert.throws(() => decodeReciprocalDeviations({
      ...METAL_RECIPROCAL, bits: Buffer.from(padded).toString('base64'),
    }), {
      name: 'Error',
      message: /corrupt: 7 pad bits are not clear/,
    }, `pad byte ${pad}`)
  }
  // The clear-pad stream is the capture and still decodes, so the guard rejects
  // only the pad row and not the whole bitstream.
  assert.equal(bytes[bytes.length - 1] >> 7, 0, 'the capture itself has clear pad bits')
  assert.doesNotThrow(() => decodeReciprocalDeviations(METAL_RECIPROCAL))
})

test('the band opens and closes on the measured edges and is not reversed', () => {
  const { bandLow, bandHigh } = METAL_RECIPROCAL
  // The first selected mantissa sits one grid step above the low edge and the
  // one before it below, so a limit nudged by a single mantissa changes the
  // band. Both edges are inclusive, so the tightest selected mantissa is the
  // last one whose position still fits inside the band.
  const first = 1084
  const last = MANTISSAS - 1
  assert.ok(reciprocalGridPosition(first - 1) < bandLow, 'the mantissa before the band is out')
  assert.ok(reciprocalGridPosition(first) >= bandLow, 'the first band mantissa is in')
  assert.ok(reciprocalGridPosition(last) <= bandHigh, 'the last grid mantissa is in')
  // 0.5 lies inside the band, and inReciprocalBand special-cases mantissa 0
  // because the grid position of zero is 0: without that guard the band would
  // select the first mantissa and shift every bit in the stream by one.
  assert.equal(reciprocalGridPosition(0), 0)
  assert.ok(reciprocalGridPosition(0) < bandLow, 'mantissa 0 is below the band on position')
  assert.equal(inReciprocalBand(0, METAL_RECIPROCAL), false, 'but it is excluded by rule')
  // An inverted or empty band would select nothing and decode to a silent
  // all-zero table, so pin the orientation of the two limits.
  assert.ok(bandLow < bandHigh, 'the low edge is below the high edge')
  assert.ok(bandHigh - bandLow >= 0.4, 'the band spans the measured width')
})

test('the stream is canonical base64, so no spare quantum bits are set', () => {
  const cleaned = METAL_RECIPROCAL.bits.replace(/\s+/g, '')
  const bytes = stream()
  assert.equal(bytes.length % 3, 2, 'the length is not a multiple of three')
  assert.equal(cleaned.length % 4, 0, 'so the encoding needs one pad character')
  assert.equal(cleaned.at(-1), '=', 'the pad character is written')
  assert.equal(Buffer.from(bytes).toString('base64'), cleaned, 'the literal is the canonical encoding')
  // Trailing bits of the final quantum are not data: the decoder cannot see
  // them, and the byte length is the only row that would. Re-encoding a stream
  // whose spare bits are set yields the same 450,971 bytes, so a row built that
  // way decodes to the same table and keeps every count.
  const padded = Uint8Array.from(bytes)
  padded[padded.length - 1] |= 0x80
  const spareSet = Buffer.from(padded).toString('base64')
  assert.notEqual(spareSet, cleaned, 'the spare bits change the text')
  assert.equal(Buffer.from(spareSet, 'base64').length, bytes.length, 'but not the decoded length')
  assert.doesNotThrow(() => decodeReciprocalDeviations(METAL_RECIPROCAL))
})

test('the decoder rejects a degenerate band instead of returning a zero table', () => {
  // Each of these rows selects no mantissa, so the stream and both totals agree
  // at zero and every length and count check downstream passes. Only an
  // explicit interval guard keeps such a row from decoding to a table of zeros,
  // which would report every float32 divisor as correctly rounded.
  for (const band of [{ bandLow: 0.9, bandHigh: 0.2 }, { bandLow: NaN }, { bandHigh: Infinity },
    { bandHigh: -Infinity }, { bandLow: undefined }]) {
    const row = { ...METAL_RECIPROCAL, bandBits: 0, bits: '', positiveDeviations: 0, negativeDeviations: 0, ...band }
    assert.throws(() => decodeReciprocalDeviations(row), {
      name: 'Error',
      message: /corrupt: band limits are not an interval/,
    }, JSON.stringify(band))
  }
  // The real row is a proper interval and still decodes.
  assert.doesNotThrow(() => decodeReciprocalDeviations(METAL_RECIPROCAL))
})

test('band limits are pinned to the float32 grid, not just ordered', () => {
  // `inReciprocalBand` compares the limits against a position in [0, 1), so a
  // band parked wholly off the grid selects no mantissa. Together with an empty
  // stream and zero totals that row passes every length and count check and
  // decodes to an all-zero table, which reports every divisor as correctly
  // rounded. Order alone does not catch it: 1.2 < 1.5.
  const empty = { bandBits: 0, bits: '', positiveDeviations: 0, negativeDeviations: 0 }
  for (const band of [{ bandLow: 1.2, bandHigh: 1.5 }, { bandLow: -1, bandHigh: -0.5 },
    { bandLow: -1e-9, bandHigh: 0.5 }, { bandLow: 0.5, bandHigh: 1 + 1e-9 }]) {
    assert.throws(() => decodeReciprocalDeviations({ ...empty, ...band }), {
      name: 'Error',
      message: /corrupt: band limits are off the grid/,
    }, JSON.stringify(band))
  }
  // The measured limits sit inside the grid, so the real row still decodes.
  assert.ok(METAL_RECIPROCAL.bandLow >= 0 && METAL_RECIPROCAL.bandHigh <= 1)
  assert.doesNotThrow(() => decodeReciprocalDeviations(METAL_RECIPROCAL))
})

test('a zero-width band on the grid decodes as an empty table, not an error', () => {
  // The two guards reject only reversed, non-finite and off-grid limits; a band
  // of zero width at a grid position is a legal empty selection. Pinning it here
  // keeps the guard from widening to `bandLow >= bandHigh`, which would reject a
  // re-minted capture whose limits happen to touch.
  const row = { bandBits: 0, bits: '', positiveDeviations: 0, negativeDeviations: 0, bandLow: 0.5, bandHigh: 0.5 }
  const table = decodeReciprocalDeviations(row)
  assert.equal(table.length, MANTISSAS >> 3)
  assert.equal(table.some((byte) => byte !== 0), false, 'no mantissa deviates')
})

test('the deviation totals are counts, not just a matching sum', () => {
  // The decoder compares only `positiveDeviations + negativeDeviations` with the
  // number of set bits, so halves that are fractional or negative keep the sum
  // and decode cleanly to a table no capture measured. The generator writes both
  // rows from integer counters, so anything else is a corrupt row.
  const total = METAL_RECIPROCAL.positiveDeviations + METAL_RECIPROCAL.negativeDeviations
  for (const [positiveDeviations, negativeDeviations] of [
    [0.5, total - 0.5], [-1, total + 1], [total + 0.25, -0.25],
    [NaN, total], [total, Infinity],
  ]) {
    assert.throws(() => decodeReciprocalDeviations({ ...METAL_RECIPROCAL, positiveDeviations, negativeDeviations }), {
      name: 'Error',
      message: /corrupt: deviation totals are not counts/,
    }, `${positiveDeviations} + ${negativeDeviations}`)
  }
  // Swapping the two totals reverses every correction but keeps the sum, and a
  // row that puts every deviation in one direction is still two valid counts, so
  // both stay legal for the decoder; the direction split is pinned elsewhere.
  for (const [positiveDeviations, negativeDeviations] of [
    [METAL_RECIPROCAL.negativeDeviations, METAL_RECIPROCAL.positiveDeviations],
    [-0, total], [total, 0],
  ]) {
    assert.doesNotThrow(() => decodeReciprocalDeviations({
      ...METAL_RECIPROCAL, positiveDeviations, negativeDeviations,
    }), `${positiveDeviations} + ${negativeDeviations}`)
  }
  assert.doesNotThrow(() => decodeReciprocalDeviations(METAL_RECIPROCAL))
})

test('the totals split by direction the way the band mantissas do', () => {
  const { up, down, table } = walk()
  // A mantissa below the midpoint of the float32 grid rounds the reciprocal up
  // and one above it rounds down, so these are per-direction counts of the same
  // bits: swapping them keeps their sum and reverses every correction.
  assert.equal(up, METAL_RECIPROCAL.positiveDeviations, 'deviations rounded up')
  assert.equal(down, METAL_RECIPROCAL.negativeDeviations, 'deviations rounded down')
  assert.deepEqual([up, down], [859417, 8757])
  assert.ok(up + down < MANTISSAS >> 3, 'fewer than one deviating mantissa in eight')
  assert.equal(createHash('sha256').update(table).digest('hex'), METAL_RECIPROCAL.tableSha256,
    'the 2-bit table rebuilt from the stream is the captured one')
  assert.match(METAL_RECIPROCAL.tableSha256, /^[0-9a-f]{64}$/)
})
