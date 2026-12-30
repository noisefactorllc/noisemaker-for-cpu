import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function fixtureSha256(source) {
  return createHash('sha256').update(source.toString().replace(/\r\n/g, '\n')).digest('hex')
}

function listGoldenPngs(directory) {
  return readdir(directory, { withFileTypes: true, recursive: true }).then((entries) =>
    entries.filter((entry) => entry.isFile() && entry.name.endsWith('.golden.png')).map((entry) => join(entry.parentPath ?? entry.path, entry.name)),
  )
}

test('every retained golden has a provenance manifest entry whose sha256 matches the file bytes', async () => {
  const manifest = JSON.parse(await readFile(join(projectRoot, 'parity/goldens/provenance.json'), 'utf8'))
  const goldens = await listGoldenPngs(join(projectRoot, 'parity/goldens'))
  assert.ok(goldens.length > 100, `expected the full retained golden set, found ${goldens.length}`)
  for (const path of goldens) {
    const key = relative(join(projectRoot, 'parity/goldens'), path).split('\\').join('/')
    const entry = manifest.goldens[key]
    assert.ok(entry, `golden ${key} is missing from parity/goldens/provenance.json`)
    const sha256 = createHash('sha256').update(await readFile(path)).digest('hex')
    assert.equal(entry.sha256, sha256, `manifest sha256 for ${key} does not match the file bytes; regenerate the capture record, do not relabel`)
  }
})

test('a re-added golden records the current addition rather than its deleted predecessor', async () => {
  const manifest = JSON.parse(await readFile(join(projectRoot, 'parity/goldens/provenance.json'), 'utf8'))
  const path = 'parity/goldens/defaults/filter3d__flow3d.golden.png'
  const currentAddition = 'a39f94f24fd9550a74384867334fbd55cf173a84'
  assert.equal(manifest.goldens['defaults/filter3d__flow3d.golden.png'].introducedIn, currentAddition)
  const { stdout: shallow } = await execFileAsync('git', ['rev-parse', '--is-shallow-repository'], { cwd: projectRoot })
  if (shallow.trim() === 'true') return
  const { stdout } = await execFileAsync('git', ['log', '--diff-filter=A', '--follow', '--format=%H', '--', path], { cwd: projectRoot })
  const latestAddition = stdout.trim().split('\n').filter(Boolean)[0]
  assert.ok(latestAddition)
  assert.equal(currentAddition, latestAddition)
})

test('provenance entries never borrow the generated kernel pin as a capture revision', async () => {
  const manifest = JSON.parse(await readFile(join(projectRoot, 'parity/goldens/provenance.json'), 'utf8'))
  const { UPSTREAM_REVISION } = await import(new URL('../src/effects/generated/upstream-snapshot.js', import.meta.url))
  for (const [key, entry] of Object.entries(manifest.goldens)) {
    if (entry.captureRevision !== null) {
      assert.notEqual(entry.captureRevision, UPSTREAM_REVISION, `${key}: the kernel pin must not be recorded as the reference capture revision`)
      assert.ok(typeof entry.captureRevision === 'string' && entry.captureRevision.length > 0, `${key}: a recorded capture revision must be a non-empty string`)
    }
  }
})

test('parity report identifies reference-image provenance separately from the source revision', async () => {
  const { stdout } = await execFileAsync('node', ['scripts/parity/run.js', '--only', 'filter/bloom', '--json'], { cwd: projectRoot })
  const summary = JSON.parse(stdout)
  assert.ok(summary.sourceRevision, 'summary must keep the candidate source revision')
  assert.ok(summary.results, 'summary must expose per-comparison results')
  for (const result of summary.results) {
    assert.ok(result.reference, `${result.id}: comparison is missing its reference provenance block`)
    assert.equal(result.reference.provenance === 'recorded', typeof result.reference.captureRevision === 'string', `${result.id}: provenance label and captureRevision must agree`)
    if (result.reference.provenance === 'unknown') {
      assert.equal(result.reference.captureRevision, null, `${result.id}: unknown provenance must not borrow a revision label`)
    }
    assert.notEqual(result.reference.captureRevision, summary.sourceRevision, `${result.id}: kernel updates cannot relabel reference captures`)
  }
  assert.ok(summary.referenceProvenance, 'summary must aggregate reference provenance counts')
  assert.equal(summary.referenceProvenance.unknown + summary.referenceProvenance.recorded, summary.results.length)
})

function historicalCapture(id, record) {
  if (record?.sourceRevision === '0bd35aa1adf866a17d22f4cbff1a3d0597625f7c') {
    return historicalCapture(id, record.replaces.captureRecord)
  }
  if (record?.replaces?.captureRecord && (
    record.sourceRevision === '74aae7c5dd3a641a74131651a82104897d57e2dc' ||
    record.sourceRevision === '50d8877f11a9870994274e0213eebb9b06729733'
  )) {
    return record.replaces.captureRecord
  }
  return record
}

test('the new WebGL2 captures bind their source, program, timing and repeated readbacks', async () => {
  const manifest = JSON.parse(await readFile(join(projectRoot, 'parity/goldens/provenance.json'), 'utf8'))
  const records = JSON.parse(await readFile(join(projectRoot, 'scripts/parity/capture-records.json'), 'utf8'))
  const { readPng } = await import('../src/node/png.js')
  const batches = [
    ['2026-12-11-m4-metal-webgl2-74aae7c5', '74aae7c5dd3a641a74131651a82104897d57e2dc'],
    ['2026-12-13-m4-metal-webgl2-50d8877f', '50d8877f11a9870994274e0213eebb9b06729733'],
    ['2026-12-17-m4-metal-webgl2-0bd35aa1', '0bd35aa1adf866a17d22f4cbff1a3d0597625f7c'],
  ]
  const leniaDensityFixture = (await readFile(join(projectRoot, 'parity/upstream-defaults/points__lenia.dsl'), 'utf8'))
    .replace('.pointsRender()', '.pointsRender(density: 0.1)')
  for (const [captureRev, sourceRev] of batches) {
    const captured = Object.entries(records).filter(([, entry]) => entry.captureRevision === captureRev)
    assert.ok(captured.length > 0, `${captureRev}: no records found`)
    for (const [key, { captureRecord: capture }] of captured) {
      assert.deepEqual(manifest.goldens[key].captureRecord, capture, key)
      assert.equal(capture.sourceRevision, sourceRev, key)
      const name = key.split('/').at(-1).replace('.golden.png', '')
      const expectedFixture = key === 'variants/points__lenia_density01.golden.png'
        ? fixtureSha256(leniaDensityFixture)
        : fixtureSha256(await readFile(join(projectRoot, `parity/upstream-defaults/${name}.dsl`)))
      assert.equal(capture.fixtureSha256, expectedFixture, key)
      assert.equal(capture.programStateApplied, true, key)
      assert.equal(capture.independentRenderers, 2, key)
      assert.equal(capture.readsPerRenderer, 2, key)
      assert.ok(Date.parse(capture.startedAt) <= Date.parse(capture.completedAt), key)
      if (capture.frames > 1) assert.equal(capture.frameTimes, 'wrap01(time - (frames - 1 - i) / 600)', key)
      const png = await readPng(join(projectRoot, 'parity/goldens', key))
      const hash = createHash('sha256').update(png.data).digest('hex')
      assert.deepEqual(capture.readbacks, [{
        surface: capture.surface.presented, sha256: hash, repeatSha256: hash,
        independentSha256: hash, independentRepeatSha256: hash,
      }], key)
    }
  }
  assert.equal(records['defaults/synth__navierStokes.golden.png'].captureRevision, '2026-12-11-m4-metal-webgl2-74aae7c5')
  const newest = Object.values(records).filter(entry => entry.captureRevision === '2026-12-17-m4-metal-webgl2-0bd35aa1')
  assert.equal(newest.length, 283)
  assert.equal(newest.filter(entry => entry.captureRecord.replaces).length, 83)
  for (const { captureRecord } of newest) {
    assert.equal(captureRecord.sourceFilesVerified, 3558)
    assert.match(captureRecord.renderer, /ANGLE Metal Renderer: Apple M4/)
  }
  const captured50 = Object.values(records).filter(entry =>
    [entry, entry.captureRecord.replaces].some(batch => batch?.captureRevision === '2026-12-13-m4-metal-webgl2-50d8877f'))
  assert.equal(captured50.length, 33)
})

test('historical NEAR authority validation preserves each original capture and binds its exact pixels', async () => {
  const manifest = JSON.parse(await readFile(join(projectRoot, 'parity/goldens/provenance.json'), 'utf8'))
  const records = JSON.parse(await readFile(join(projectRoot, 'scripts/parity/capture-records.json'), 'utf8'))
  const { UPSTREAM_REVISION } = await import('../src/effects/generated/upstream-snapshot.js')
  for (const id of ['points/buddhabrot', 'synth/navierStokes', 'points/hydraulic', 'points/dla', 'points/flock']) {
    const key = `defaults/${id.replace('/', '__')}.golden.png`
    const capture = historicalCapture(id, manifest.goldens[key].captureRecord)
    assert.equal(capture.sourceRevision, '6cb1a3c3e21010db956d41e7a6d57a02b0be1e7d')
    const validation = capture.authorityValidation
    assert.equal(validation?.sourceRevision, 'c4f7cdd7656eb3e3ca8ced6624f19d6474607de8', id)
    assert.deepEqual(historicalCapture(id, records[key].captureRecord).authorityValidation, validation)
    assert.equal(validation.independentRenderers, 2)
    assert.equal(validation.readsPerRenderer, 2)
    const fixture = await readFile(join(projectRoot, `parity/upstream-defaults/${id.replace('/', '__')}.dsl`))
    assert.equal(validation.fixtureSha256, fixtureSha256(fixture))
    for (const readback of validation.readbacks) {
      const original = capture.readbacks.find(value => value.id === readback.surface)
      assert.equal(readback.sha256, original.sha256)
      assert.deepEqual([readback.repeatSha256, readback.independentSha256, readback.independentRepeatSha256], [readback.sha256, readback.sha256, readback.sha256])
    }
  }
})

test('NEAR authority validation records the actual current-source capture times and verified input count', async () => {
  const manifest = JSON.parse(await readFile(join(projectRoot, 'parity/goldens/provenance.json'), 'utf8'))
  const times = [
    ['points/buddhabrot', '2026-10-21T23:25:28.431Z', '2026-10-21T23:25:28.803Z'],
    ['synth/navierStokes', '2026-10-21T23:25:28.254Z', '2026-10-21T23:25:28.405Z'],
    ['points/hydraulic', '2026-10-21T23:25:28.832Z', '2026-10-21T23:25:29.091Z'],
    ['points/dla', '2026-10-21T23:25:29.117Z', '2026-10-21T23:25:29.335Z'],
    ['points/flock', '2026-10-21T23:25:29.360Z', '2026-10-21T23:25:29.556Z'],
  ]
  for (const [id, startedAt, completedAt] of times) {
    const capture = historicalCapture(id, manifest.goldens[`defaults/${id.replace('/', '__')}.golden.png`].captureRecord)
    assert.equal(capture.sourceRevision, '6cb1a3c3e21010db956d41e7a6d57a02b0be1e7d')
    const validation = capture.authorityValidation
    assert.equal(validation.sourceRevision, 'c4f7cdd7656eb3e3ca8ced6624f19d6474607de8', id)
    assert.deepEqual([validation.startedAt, validation.completedAt], [startedAt, completedAt], id)
    assert.equal(validation.sourceFilesVerified, 1600, id)
    assert.equal(validation.programStateApplied, true, id)
  }
})

test('current source revalidation does not relabel historical renderer protocols or dates', async () => {
  const { UPSTREAM_REVISION } = await import('../src/effects/generated/upstream-snapshot.js')
  for (const directory of ['oddsize-m4', 'posterize-97x43', 'seeded-hashes-m4', 'seeded-volumes-m4', 'snow-m4', 'spookyTicker-m4']) {
    const fixture = JSON.parse(await readFile(join(projectRoot, `test/fixtures/authority/${directory}/capture.json`), 'utf8'))
    assert.equal(fixture.capture.authorityRevision, '6cb1a3c3e21010db956d41e7a6d57a02b0be1e7d', directory)
    assert.equal(fixture.validation?.authorityRevision, 'c4f7cdd7656eb3e3ca8ced6624f19d6474607de8', directory)
    assert.equal(fixture.validation.verifiedRendererCount, 1)
    assert.equal(fixture.validation.readsPerVerifiedRenderer, directory === 'seeded-volumes-m4' ? 2 : 3)
    assert.equal(fixture.validation.programStateApplied, false)
    assert.ok(Date.parse(fixture.validation.startedAt) <= Date.parse(fixture.validation.completedAt))
    assert.ok(Date.parse(fixture.validation.completedAt) <= Date.parse('2026-10-20T16:16:47.931806Z'))
    const cases = directory === 'posterize-97x43' ? [fixture] : [...fixture.cases, ...(fixture.volumes ?? [])]
    assert.equal(fixture.validation.readbacks.length, cases.length)
    for (let index = 0; index < cases.length; index++) {
      const item = cases[index]
      const current = item.reference?.rgbaSha256 ?? item.rgbaSha256
      if (item.captureRecord) {
        assert.equal(item.captureRecord.sourceRevision, UPSTREAM_REVISION, item.name)
        assert.equal(item.captureRecord.readbacks[0].sha256, current, item.name)
      }
      assert.equal(fixture.validation.readbacks[index].sha256, item.captureRecord?.replaces.rgbaSha256 ?? current)
    }
  }
})

test('the scatter capture re-minted with the current pin records its own authority revision', async () => {
  const fixture = JSON.parse(await readFile(join(projectRoot, 'test/fixtures/authority/scatter-m4/capture.json'), 'utf8'))
  const revision = '6f98d26ab84f17ba7fb154bb74252d6362736f89'
  assert.equal(fixture.capture.authorityRevision, revision)
  assert.equal(fixture.validation?.authorityRevision, revision)
  assert.equal(fixture.validation.verifiedRendererCount, 1)
  assert.equal(fixture.validation.readsPerVerifiedRenderer, 3)
  assert.equal(fixture.validation.programStateApplied, false)
  assert.ok(Date.parse(fixture.validation.startedAt) <= Date.parse(fixture.validation.completedAt))
  for (let index = 0; index < fixture.cases.length; index++) {
    assert.equal(fixture.validation.readbacks[index].sha256, fixture.cases[index].reference.rgbaSha256)
  }
})

test('text capture records the measured unchanged pixels and its actual fixture', async () => {
  const manifest = JSON.parse(await readFile(join(projectRoot, 'parity/goldens/provenance.json'), 'utf8'))
  const current = manifest.goldens['defaults/filter__text.golden.png'].captureRecord
  const capture = historicalCapture('filter/text', current)
  const { decodePng } = await import('../src/node/png.js')
  const image = decodePng(await readFile(join(projectRoot, 'parity/goldens/defaults/filter__text.golden.png')))
  const raw = createHash('sha256').update(image.data).digest('hex')
  assert.equal(capture.pixelComparison?.previousPngSha256, '6624f33d8078372bd43bd4f074ad21b5c04c167df82b6bb70a1707aeae91f632')
  assert.equal(capture.pixelComparison.previousRawSha256, current.replaces.captureRecord.readbacks[0].sha256)
  assert.equal(capture.readbacks[0].sha256, current.replaces.captureRecord.readbacks[0].sha256)
  assert.notEqual(capture.readbacks[0].sha256, raw)
  assert.equal(capture.pixelComparison.identicalPixels, true)
  assert.equal(capture.fixtureSha256, fixtureSha256(await readFile(join(projectRoot, 'parity/upstream-defaults/filter__text.dsl'))))
  assert.equal(current.fixtureSha256, capture.fixtureSha256)
  assert.equal(current.readbacks[0].sha256, raw)
})

test('fixture provenance hashes ignore checkout newlines but retain source changes', async () => {
  const manifest = JSON.parse(await readFile(join(projectRoot, 'parity/goldens/provenance.json'), 'utf8'))
  for (const id of ['points/buddhabrot', 'synth/navierStokes', 'points/hydraulic', 'points/dla', 'points/flock', 'filter/text']) {
    const name = id.replace('/', '__')
    const capture = manifest.goldens[`defaults/${name}.golden.png`].captureRecord
    const expected = (capture.authorityValidation ?? capture).fixtureSha256
    const source = (await readFile(join(projectRoot, `parity/upstream-defaults/${name}.dsl`), 'utf8')).replace(/\r\n/g, '\n')
    assert.equal(fixtureSha256(source), expected, `${id}: LF`)
    assert.equal(fixtureSha256(Buffer.from(source.replace(/\n/g, '\r\n'))), expected, `${id}: CRLF`)
    assert.notEqual(fixtureSha256(`${source} `), expected, `${id}: changed source`)
  }
})

// --- Provenance helper contract edge cases (scripts/parity/lib.js) -----------
// goldenReference is the only place a golden key, a recorded sha256 and a capture
// revision meet, so its boundaries are the ones a relabel or a stray read could
// slip through. These exercise the helpers directly against a scratch golden tree.

const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises')
const { tmpdir } = await import('node:os')

async function scratchGoldenTree({ bytes = Buffer.from('golden-bytes'), manifest = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'nm-provenance-'))
  await mkdir(join(root, 'smoke'), { recursive: true })
  await writeFile(join(root, 'smoke', 'invert.golden.png'), bytes)
  if (manifest !== null) await writeFile(join(root, 'provenance.json'), manifest)
  return root
}

const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex')

test('a golden without a manifest entry reports unknown and still hashes its bytes', async () => {
  const { goldenReference, loadGoldenProvenance } = await import('../scripts/parity/lib.js')
  const { writeFile } = await import('node:fs/promises')
  const bytes = Buffer.from('unrecorded')
  const root = await scratchGoldenTree({ bytes })
  const reference = await goldenReference(root, 'smoke', 'invert', await loadGoldenProvenance(root))
  assert.deepEqual(reference, {
    image: 'parity/goldens/smoke/invert.golden.png',
    sha256: sha256Of(bytes),
    captureRevision: null,
    provenance: 'unknown',
  })
  assert.ok(writeFile)
})

test('a blank or whitespace capture revision is reported as unknown, never recorded', async () => {
  const { goldenReference } = await import('../scripts/parity/lib.js')
  const bytes = Buffer.from('blank-revision')
  const root = await scratchGoldenTree({ bytes })
  const key = 'smoke/invert.golden.png'
  for (const captureRevision of ['', '   ', '\t\n', undefined, null, 0]) {
    const reference = await goldenReference(root, 'smoke', 'invert', new Map([[key, { sha256: sha256Of(bytes), captureRevision }]]))
    assert.equal(reference.provenance, 'unknown', `captureRevision ${JSON.stringify(captureRevision)} must not be recorded`)
    assert.equal(reference.captureRevision, null, `captureRevision ${JSON.stringify(captureRevision)} must not be echoed`)
  }
  const recorded = await goldenReference(root, 'smoke', 'invert', new Map([[key, { sha256: sha256Of(bytes), captureRevision: ' 2026-12-17-m4-metal-webgl2-0bd35aa1 ' }]]))
  assert.equal(recorded.provenance, 'recorded')
  assert.equal(recorded.captureRevision, '2026-12-17-m4-metal-webgl2-0bd35aa1')
})

test('provenance label and captureRevision always agree for every retained golden', async () => {
  const { goldenReference, loadGoldenProvenance } = await import('../scripts/parity/lib.js')
  const goldenRoot = join(projectRoot, 'parity/goldens')
  const provenance = await loadGoldenProvenance(goldenRoot)
  assert.ok(provenance.size > 100, `expected the full provenance map, found ${provenance.size}`)
  let recorded = 0
  for (const key of provenance.keys()) {
    const [suite, file] = key.split('/')
    const reference = await goldenReference(goldenRoot, suite, file.replace(/\.golden\.png$/, ''), provenance)
    assert.equal(reference.provenance === 'recorded', typeof reference.captureRevision === 'string', key)
    if (reference.provenance === 'recorded') {
      recorded += 1
      assert.ok(reference.captureRevision.trim().length > 0, `${key}: recorded revision must be non-blank`)
    }
    assert.equal(reference.image, `parity/goldens/${key}`, key)
  }
  assert.equal(recorded, [...provenance.values()].filter((entry) => typeof entry.captureRevision === 'string' && entry.captureRevision.trim().length > 0).length)
})

test('a golden key that escapes the golden root is rejected before it is read', async () => {
  const { goldenReference } = await import('../scripts/parity/lib.js')
  const { writeFile } = await import('node:fs/promises')
  const root = await scratchGoldenTree({})
  const outside = join(root, 'secret.golden.png')
  await writeFile(outside, Buffer.from('outside-bytes'))
  const provenance = new Map([['../secret.golden.png', { sha256: sha256Of(Buffer.from('outside-bytes')), captureRevision: 'forged' }]])
  await assert.rejects(goldenReference(root, '..', 'secret', provenance), (error) => {
    assert.equal(error.constructor, TypeError)
    assert.match(error.message, /resolves outside/)
    return true
  })
  await assert.rejects(goldenReference(join(root, 'smoke'), '..', 'secret', new Map()), /resolves outside/)
})

test('a rewritten golden fails the sha256 cross-check instead of being relabeled', async () => {
  const { goldenReference } = await import('../scripts/parity/lib.js')
  const original = Buffer.from('original-capture')
  const root = await scratchGoldenTree({ bytes: original })
  const key = 'smoke/invert.golden.png'
  const provenance = new Map([[key, { sha256: sha256Of(original), captureRevision: 'old-revision' }]])
  assert.equal((await goldenReference(root, 'smoke', 'invert', provenance)).captureRevision, 'old-revision')
  // A regenerated golden keeps the recorded sha256 but no longer matches the bytes.
  await writeFile(join(root, 'smoke', 'invert.golden.png'), Buffer.from('regenerated-capture'))
  await assert.rejects(goldenReference(root, 'smoke', 'invert', provenance), /does not match its provenance record/)
  await assert.rejects(
    goldenReference(root, 'smoke', 'invert', new Map([[key, { sha256: sha256Of(original), captureRevision: 'new-revision' }]])),
    /does not match its provenance record/,
  )
  // One byte past the recorded digest still fails: the check is exact, not fuzzy.
  const exact = sha256Of(Buffer.from('regenerated-capture'))
  assert.equal((await goldenReference(root, 'smoke', 'invert', new Map([[key, { sha256: exact, captureRevision: 'new-revision' }]]))).captureRevision, 'new-revision')
})

test('a missing or malformed provenance manifest is not silently treated as recorded', async () => {
  const { loadGoldenProvenance } = await import('../scripts/parity/lib.js')
  const { writeFile } = await import('node:fs/promises')
  assert.equal((await loadGoldenProvenance(await scratchGoldenTree())).size, 0)
  const malformed = await scratchGoldenTree({ manifest: '{ "format": 1' })
  await assert.rejects(loadGoldenProvenance(malformed), SyntaxError)
  const empty = await scratchGoldenTree({ manifest: '{"format":1,"goldens":{}}' })
  assert.equal((await loadGoldenProvenance(empty)).size, 0)
  await writeFile(join(malformed, 'provenance.json'), '{"format":1,"goldens":[]}')
  assert.equal((await loadGoldenProvenance(malformed)).size, 0)
})
