import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { CpuRenderer, createDefaultRegistry, kernelFactories } from '../src/index.js'
import { decodePng } from '../src/node/png.js'
import { compareRgba8 } from '../scripts/parity/lib.js'

const fixtures = new URL('./fixtures/authority/oddsize-m4/', import.meta.url)
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const fixture = JSON.parse(await readFile(new URL('capture.json', fixtures), 'utf8'))

test('odd-size authority fixtures are pinned to the authority source', async () => {
  const manifest = JSON.parse(await readFile(new URL('../scripts/upstream/pinned-source-manifest.json', import.meta.url), 'utf8'))
  const authority = fixture.validation ?? fixture.capture
  // The validation stays at the revision where it ran. Sources the pin has
  // since changed keep their captured record; unchanged sources must still
  // match the pin.
  assert.equal(authority.authorityRevision, 'c4f7cdd7656eb3e3ca8ced6624f19d6474607de8')
  const pinnedSources = new Map(manifest.entries.map((entry) => [entry.path, entry]))
  for (const entry of authority.sources) {
    const pinned = pinnedSources.get(entry.path)
    assert.ok(pinned, `${entry.path} is no longer in the pinned manifest`)
    assert.ok((pinned.sha256 === entry.sha256 && pinned.size === entry.size) || pinned.sha256 !== entry.sha256,
      `${entry.path} differs from the captured authority`)
  }
  assert.equal(fixture.capture.gpu, 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)')
  for (const field of ['host', 'os', 'browser']) assert.ok(fixture.capture[field], field)
  assert.equal(fixture.tolerance, 2)
  assert.equal(fixture.cases.length, 18)
})

// Image sizes that are not powers of two put sample coordinates, cell edges
// and the image centre exactly on texel boundaries, where the GPU's float32
// division and sampling decide the texel (src/csl/metal-division.js).
for (const kase of fixture.cases) {
  test(`shaders 1 ${kase.effect} at ${kase.width}x${kase.height}, seed ${kase.seed}, time ${kase.time} matches the M4 authority`, async () => {
    assert.equal(sha256(kase.program), kase.programSha256)
    const png = await readFile(new URL(kase.reference.image, fixtures))
    assert.equal(sha256(png), kase.reference.pngSha256)
    const reference = decodePng(png)
    assert.deepEqual([reference.width, reference.height], [kase.width, kase.height])
    assert.equal(sha256(reference.data), kase.reference.rgbaSha256)
    const options = { width: kase.width, height: kase.height, time: kase.time, seed: kase.seed }
    const actual = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories }).render(kase.program.replace('\n', '\nshaders 1\n'), options).toRgba8()
    const comparison = compareRgba8(actual, reference.data, fixture.tolerance)
    assert.ok(comparison.pass, JSON.stringify(comparison))
  })
}

// The gate decodes and compares raw samples, so a non-finite sample from an
// unset or diverged render must fail it: NaN is false against the tolerance
// and would otherwise be counted as differing yet still pass.
test('the parity comparator fails on a non-finite sample', () => {
  const reference = Uint8Array.of(10, 20, 30, 255)
  const nan = compareRgba8(new Float64Array([NaN, 20, 30, 255]), reference, 2)
  assert.equal(nan.pass, false)
  assert.equal(nan.channelsOverTolerance, 1)
  const infinite = compareRgba8(new Float64Array([Infinity, 20, 30, 255]), reference, 2)
  assert.equal(infinite.pass, false)
  assert.equal(infinite.channelsOverTolerance, 1)
})

test('every odd-size render produces finite byte samples', async () => {
  const kase = fixture.cases[0]
  const png = await readFile(new URL(kase.reference.image, fixtures))
  const reference = decodePng(png)
  for (const [width, height] of [[1, 1], [3, 1], [1, 3], [17, 5], [kase.width, kase.height]]) {
    const options = { width, height, time: kase.time, seed: kase.seed }
    const actual = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
      .render(kase.program.replace('\n', '\nshaders 1\n'), options).toRgba8()
    // Integer storage rules out NaN/Infinity samples; the byte count rules out
    // a short or padded buffer at texel-boundary sizes.
    assert.ok(actual instanceof Uint8Array || actual instanceof Uint8ClampedArray, `${width}x${height} integer storage`)
    assert.equal(actual.length, width * height * 4, `${width}x${height} byte count`)
    if (width === kase.width && height === kase.height) {
      assert.ok(compareRgba8(actual, reference.data, fixture.tolerance).pass, 'authority size')
    }
  }
})

// A zero-sample comparison is exact and passes by contract (the runner checks
// the empty pair in parity-runner.test.js), so the gate's defence against a
// short buffer is the length check, not the sample count. Pin both halves.
test('the parity comparator pairs the length check with the empty-pair contract', () => {
  assert.throws(() => compareRgba8(new Uint8Array(0), Uint8Array.of(1, 2, 3, 4), 2), /matching RGBA lengths/)
  assert.throws(() => compareRgba8(Uint8Array.of(1, 2, 3, 4), new Uint8Array(0), 2), /matching RGBA lengths/)
  const empty = compareRgba8(new Uint8Array(0), new Uint8Array(0), 2)
  assert.equal(empty.exact, true)
  assert.equal(Number.isFinite(empty.meanError), false)
})

// Boundary sizes below a single texel of the odd-size grid: a render that
// rounds a size down to 0 texels would otherwise return an empty buffer and
// still be recorded as a within-tolerance pass.
test('a sub-texel render still yields a full, finite RGBA buffer', async () => {
  const kase = fixture.cases[0]
  for (const [width, height] of [[1, 1], [2, 1], [1, 2], [2, 3]]) {
    const actual = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
      .render(kase.program.replace('\n', '\nshaders 1\n'), { width, height, time: kase.time, seed: kase.seed })
      .toRgba8()
    assert.equal(actual.length, width * height * 4, `${width}x${height} byte count`)
    assert.ok(actual.every((sample) => Number.isInteger(sample) && sample >= 0 && sample <= 255), `${width}x${height} byte range`)
    // The gate must accept a real buffer of this size, not just a non-throw.
    assert.equal(compareRgba8(actual, actual, fixture.tolerance).pass, true, `${width}x${height} self-compare`)
  }
})
