import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { CpuRenderer, Surface, createDefaultRegistry, kernelFactories } from '../src/index.js'
import { decodePng } from '../src/node/png.js'
import { compareRgba8 } from '../scripts/parity/lib.js'

// GPU authority captures of single-frame programs outside the 8x8 default
// fixtures (other sizes, seeds, times and inputs). Each directory's capture.json
// records the pinned sources, the capture host and protocol, and one entry per
// case. A case expects exact bytes, the ±2 contract (strict), or a reviewed NEAR
// residual whose CPU candidate and measured difference are pinned.
const CAPTURE_DIRECTORIES = ['noise-m4', 'scatter-m4', 'snow-m4', 'spookyTicker-m4']
// Per directory, the authority revision its validation ran at. The scatter
// capture was re-minted on the Apple M4 authority with the 6f98d26a pin; the
// other directories keep their earlier validation records.
const EXPECTED_VALIDATION_REVISIONS = {
  'noise-m4': '74aae7c5dd3a641a74131651a82104897d57e2dc',
  'scatter-m4': '6f98d26ab84f17ba7fb154bb74252d6362736f89',
  'snow-m4': 'c4f7cdd7656eb3e3ca8ced6624f19d6474607de8',
  'spookyTicker-m4': 'c4f7cdd7656eb3e3ca8ced6624f19d6474607de8',
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

const manifest = JSON.parse(await readFile(new URL('../scripts/upstream/pinned-source-manifest.json', import.meta.url), 'utf8'))
const pinnedSources = new Map(manifest.entries.map((entry) => [entry.path, entry]))

for (const directory of CAPTURE_DIRECTORIES) {
  const root = new URL(`./fixtures/authority/${directory}/`, import.meta.url)
  const fixture = JSON.parse(await readFile(new URL('capture.json', root), 'utf8'))

  test(`${directory} records pinned sources and stable captures`, () => {
    const authority = fixture.validation ?? fixture.capture
    // The validation stays at the revision where it ran. Sources the pin has
    // since changed keep their captured record; unchanged sources must still
    // match the pin.
    assert.equal(authority.authorityRevision, EXPECTED_VALIDATION_REVISIONS[directory])
    for (const entry of authority.sources) {
      const pinned = pinnedSources.get(entry.path)
      assert.ok(pinned, `${entry.path} is no longer in the pinned manifest`)
      assert.ok((pinned.sha256 === entry.sha256 && pinned.size === entry.size) || pinned.sha256 !== entry.sha256,
        `${entry.path} differs from the captured authority`)
    }
    assert.equal(fixture.tolerance, 2)
    for (const kase of fixture.cases) {
      assert.equal(sha256(kase.program), kase.programSha256, kase.name)
      const { writeSha256, repeatSha256, independentSha256 } = kase.independentCaptures
      assert.equal(writeSha256, kase.reference.rgbaSha256, kase.name)
      assert.equal(repeatSha256, writeSha256, kase.name)
      assert.equal(independentSha256, writeSha256, kase.name)
      if (kase.captureRecord) {
        const record = kase.captureRecord
        assert.equal(record.sourceRevision, '0bd35aa1adf866a17d22f4cbff1a3d0597625f7c')
        assert.equal(record.fixtureSha256, kase.programSha256)
        assert.deepEqual([record.width, record.height, record.time, record.seed], [kase.width, kase.height, kase.time, kase.seed])
        assert.match(record.renderer, /Metal.*Apple M4/)
        const [read] = record.readbacks
        assert.deepEqual([read.sha256, read.repeatSha256, read.independentSha256, read.independentRepeatSha256],
          Array(4).fill(writeSha256))
      }
      if (directory === 'noise-m4') {
        assert.equal(kase.independentCaptures.independentRepeatSha256, writeSha256, kase.name)
        assert.equal(kase.independentCaptures.surface, 'global_o0_write')
        assert.ok(Date.parse(kase.startedAt) <= Date.parse(kase.completedAt))
      }
    }
  })

  for (const kase of fixture.cases) {
    test(`${directory} ${kase.name} matches the authority capture (${kase.expect})`, async () => {
      const png = await readFile(new URL(kase.reference.image, root))
      assert.equal(sha256(png), kase.reference.pngSha256)
      const reference = decodePng(png)
      assert.deepEqual([reference.width, reference.height], [kase.width, kase.height])
      assert.equal(sha256(reference.data), kase.reference.rgbaSha256)

      const blank = () => {
        const surface = new Surface(kase.width, kase.height)
        surface.format = 'rgba16f'
        return surface
      }
      let imageTex = blank
      if (kase.input) {
        const inputPng = await readFile(new URL(kase.input.image, root))
        assert.equal(sha256(inputPng), kase.input.pngSha256)
        const input = decodePng(inputPng)
        assert.deepEqual([input.width, input.height], [kase.width, kase.height])
        assert.equal(sha256(input.data), kase.input.rgbaSha256)
        imageTex = () => Surface.fromRgba8(kase.width, kase.height, input.data)
      }
      const options = () => ({
        width: kase.width,
        height: kase.height,
        time: kase.time,
        seed: kase.seed,
        externalTextures: { imageTex: imageTex(), textTex: blank() },
        oneShot: 'initial',
      })
      const renderer = () => new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
      // Historical noise readbacks use the bundled pre-normalization shader.
      const historicalNoise = directory !== 'noise-m4' && kase.name.startsWith('noise-')
      const source = historicalNoise ? kase.program.replace('\n', '\nshaders 1\n') : kase.program
      const actual = renderer().render(source, options()).toRgba8()
      const comparison = compareRgba8(actual, reference.data, fixture.tolerance)
      if (kase.expect === 'exact') {
        assert.equal(sha256(actual), kase.reference.rgbaSha256)
      } else if (kase.expect === 'strict') {
        assert.ok(comparison.pass, JSON.stringify(comparison))
      } else {
        assert.equal(kase.expect, 'near')
        assert.equal(sha256(actual), kase.near.candidateRgbaSha256)
        const { maxError, channelsOverTolerance, differingChannels } = comparison
        assert.deepEqual({ maxError, channelsOverTolerance, differingChannels }, {
          maxError: kase.near.maxError,
          channelsOverTolerance: kase.near.channelsOverTolerance,
          differingChannels: kase.near.differingChannels,
        })
      }
      const asynchronous = await renderer().renderAsync(source, options())
      assert.deepEqual(asynchronous.toRgba8(), actual)
    })
  }
}
