import assert from 'node:assert/strict'
import test from 'node:test'

import { historicPaletteData, paletteData } from '../src/effects/generated/canonical-adapter-data.js'
import { createHistoricPaletteFactory, createPaletteFactory } from '../src/effects/adapters/palette-core.js'

test('generated adapter tables preserve every canonical palette entry', () => {
  assert.equal(historicPaletteData.length, 21)
  assert.ok(historicPaletteData.every((entry) => entry.length === 15))
  assert.equal(paletteData.length, 55)
  assert.ok(paletteData.every((entry) => entry.length === 16))
})

// The palette uniform is a user-facing index; `index: 0` and an index past the end of the
// table are both reachable (0 is the first dropdown entry, and a stale value survives a
// table shrink). Both kernels must saturate onto a real row instead of indexing past the
// array, where every read would be `undefined` -> NaN in the output pixel.
const flatTextureRuntime = (rgb) => {
  const scratch = new Float32Array(4)
  return {
    runtime: {
      beginPixel() {},
      stdlib: { texture: () => scratch.set(rgb) ?? Array.from(scratch) },
      writeColor: (input, out) => out.set(input.slice(0, 4)),
    },
  }
}

function runHistoric(index, rgb = [0.5, 0.5, 0.5, 1], smoothness = 0) {
  const { runtime } = flatTextureRuntime(rgb)
  const kernel = createHistoricPaletteFactory(historicPaletteData)({
    inputTex: { width: 1, height: 1 },
    paletteIndex: index,
    repeat: 1,
    offset: 0,
    rotation: 0,
    time: 0,
    smoothness,
    alpha: 1,
  }, runtime)
  const out = new Float32Array(4)
  kernel({ fragCoord: [0, 0] }, out)
  return out
}

test('historic palette saturates out-of-range palette indices onto a real row', () => {
  const first = runHistoric(0)
  const last = runHistoric(historicPaletteData.length - 1)
  assert.deepEqual(Array.from(first), Array.from(runHistoric(-5)), 'index 0 and below clamp to the first row')
  assert.deepEqual(Array.from(last), Array.from(runHistoric(historicPaletteData.length)), 'index at the end clamps to the last row')
  assert.deepEqual(Array.from(last), Array.from(runHistoric(999)), 'index past the end clamps to the last row')
  for (const out of [first, last]) {
    assert.ok(Array.from(out).every(Number.isFinite), 'clamped sample must stay finite')
  }
  assert.notDeepEqual(Array.from(first), Array.from(last), 'first and last rows must select different colors')
})

test('palette passes the input through untouched for an out-of-range index', () => {
  const rgb = [0.25, 0.5, 0.75, 0.4]
  const { runtime } = flatTextureRuntime(rgb)
  const kernel = createPaletteFactory(paletteData)({
    inputTex: { width: 1, height: 1 },
    paletteIndex: 0,
    repeat: 1,
    offset: 0,
    rotation: 0,
    time: 0,
    alpha: 1,
  }, runtime)
  const out = new Float32Array(4)
  kernel({ fragCoord: [0, 0] }, out)
  // Compared against the float32 narrowing of the source, since the kernel writes a Float32Array.
  assert.deepEqual(Array.from(out), rgb.map(Math.fround), 'a disabled palette must copy the source pixel')
})

// `smoothness` scales the band around each stop (0.1 per unit). At 0 the band has zero
// width, so every smoothstep collapses to its `edge0 === edge1` step and a luminance just
// above a stop jumps straight onto that stop's color. At 1 the band is +/-0.1 wide, so the
// same luminance must land strictly between the two adjacent stop colors instead. This is
// the boundary case where the widened band and the degenerate step must stay distinct.
test('historic palette smoothness widens the stop band from a hard step to a blend', () => {
  const row = historicPaletteData[0]
  const nearFirstStop = [0.21, 0.21, 0.21, 1] // luminance ~0.21, just above the 0.2 stop
  const hard = runHistoric(0, nearFirstStop, 0)
  const soft = runHistoric(0, nearFirstStop, 1)
  assert.deepEqual(
    Array.from(hard),
    [row[3], row[4], row[5], 1].map(Math.fround),
    'smoothness 0 must step exactly onto the 0.2 stop color',
  )
  assert.notDeepEqual(Array.from(soft), Array.from(hard), 'smoothness 1 must not collapse onto the same stop')
  assert.ok(Array.from(soft).every(Number.isFinite))
  assert.equal(soft[3], 1, 'alpha stays the source alpha')
  const between = [0, 1, 2].filter((channel) => {
    const low = Math.min(row[channel], row[3 + channel])
    const high = Math.max(row[channel], row[3 + channel])
    return high - low > 1e-6 && soft[channel] > low && soft[channel] < high
  })
  assert.ok(between.length > 0, `widened band must blend between adjacent stops, got ${Array.from(soft)}`)
})
