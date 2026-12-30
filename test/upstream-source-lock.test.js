import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { sourceInventory } from '../scripts/upstream/inventory.js'
import * as sourceLock from '../scripts/upstream/source-lock.js'

const FIXTURE_DIGEST = '45042a4208785921f2b9068fd3fb4d1d57334436540cd23deb2dc123330c353b'

test('upstream source lock hashes pinned paths deterministically without requiring a Git repository', async (t) => {
  // Break caught: reintroducing revision/status subprocess checks makes this non-repository
  // fixture fail even though its complete source content matches the expected digest.
  assert.equal(typeof sourceLock.computePinnedSourceDigest, 'function')

  const root = await mkdtemp(join(tmpdir(), 'noisemaker-source-lock-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'shaders', 'effects'), { recursive: true })
  await mkdir(join(root, 'shaders', 'src'), { recursive: true })
  // Create in reverse lexical order: filesystem enumeration order must not affect the lock.
  await writeFile(join(root, 'shaders', 'src', 'b.js'), 'beta\n')
  await writeFile(join(root, 'shaders', 'effects', 'a.glsl'), 'alpha\n')

  assert.equal(sourceLock.computePinnedSourceDigest(root), FIXTURE_DIGEST)
  assert.equal(sourceLock.assertPinnedSource(root, FIXTURE_DIGEST), sourceLock.PINNED_UPSTREAM_REVISION)

  await writeFile(join(root, 'shaders', 'effects', 'a.glsl'), 'changed\n')
  assert.notEqual(sourceLock.computePinnedSourceDigest(root), FIXTURE_DIGEST)
  assert.throws(
    () => sourceLock.assertPinnedSource(root, FIXTURE_DIGEST),
    /source content digest mismatch/,
  )
})

test('a Hub reference binds the engine pin and the assembled shared shaders', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'noisemaker-source-lock-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const path of ['effects', 'src', 'shared']) await mkdir(join(root, 'shaders', path), { recursive: true })
  const pin = join(root, 'hub.json')
  const include = join(root, 'shaders/shared/hash.glsl')
  await writeFile(join(root, 'shaders/effects/manifest.json'), '{}')
  await writeFile(join(root, 'shaders/src/runtime.js'), 'export {}')
  await writeFile(pin, JSON.stringify({ commit: 'a'.repeat(40) }))
  await writeFile(include, 'float h;')
  const digest = sourceLock.computePinnedSourceDigest(root)
  const paths = sourceLock.computeSourceManifest(root).map(entry => entry.path)
  assert.deepEqual(paths, ['hub.json', 'shaders/effects/manifest.json', 'shaders/shared/hash.glsl', 'shaders/src/runtime.js'])
  await writeFile(pin, JSON.stringify({ commit: 'b'.repeat(40) }))
  assert.throws(() => sourceLock.assertPinnedSource(root, digest), /content digest mismatch/)
  await writeFile(pin, JSON.stringify({ commit: 'a'.repeat(40) }))
  await writeFile(include, 'float g;')
  assert.throws(() => sourceLock.assertPinnedSource(root, digest), /content digest mismatch/)
  await rm(join(root, 'shaders/shared'), { recursive: true })
  assert.throws(() => sourceLock.computeSourceManifest(root), /shared/)
})

test('source inventory follows the prepared manifest and requires every wrapper', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'noisemaker-source-lock-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const manifest = join(root, 'manifest.json')
  await writeFile(manifest, JSON.stringify({ 'flows/apertureInk': {}, 'abstract/almostCopper': {} }))
  for (const id of ['abstract/almostCopper', 'flows/apertureInk']) {
    await mkdir(join(root, id), { recursive: true })
    await writeFile(join(root, id, 'definition.js'), 'export default {}')
  }
  assert.deepEqual(sourceInventory(root), ['abstract/almostCopper', 'flows/apertureInk'])
  await rm(join(root, 'flows/apertureInk/definition.js'))
  assert.throws(() => sourceInventory(root), /Missing prepared definition/)
  await writeFile(manifest, JSON.stringify({ '../other': {} }))
  assert.throws(() => sourceInventory(root), /Invalid effect ID/)
})

test('path ordering is pinned to a locale, so the digest does not drift with the host locale setting', async (t) => {
  // Break caught: reverting to a bare `localeCompare` re-sorts the tree by the
  // ambient ICU locale. en_US and tr_TR disagree on case order ("I.glsl" vs
  // "i.glsl"), which yields a different digest for identical bytes and would
  // fail the pin on a differently-configured machine or CI image.
  assert.equal(new Intl.Collator('en-US').compare('i.glsl', 'I.glsl'), -1)
  assert.equal(new Intl.Collator('tr-TR').compare('i.glsl', 'I.glsl'), 1)

  const root = await mkdtemp(join(tmpdir(), 'noisemaker-source-lock-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const path of ['effects', 'src']) await mkdir(join(root, 'shaders', path), { recursive: true })
  await writeFile(join(root, 'shaders', 'src', 'i.glsl'), 'lower\n')
  await writeFile(join(root, 'shaders', 'src', 'I.glsl'), 'upper\n')

  // en-US collation: lowercase sorts first, regardless of creation order.
  assert.deepEqual(
    sourceLock.computeSourceManifest(root).map((entry) => entry.path),
    ['shaders/src/i.glsl', 'shaders/src/I.glsl'],
  )
  // The digest must equal an independently built en-US ordering, which is the
  // contract the committed manifest was generated under.
  assert.equal(sourceLock.computePinnedSourceDigest(root), 'c92b9e2ddd813b15c56898e991f3c5a29815950b5b5e8276b931e2433e6f68d4')
})

test('symlinks and non-regular entries are rejected instead of silently omitted', async (t) => {
  // Break caught: the old traversal only collected `isFile()` entries and
  // skipped everything else, so a symlink pointing at real GLSL hashed into
  // neither the manifest nor the digest - content could enter the tree while
  // staying outside the pin.
  const root = await mkdtemp(join(tmpdir(), 'noisemaker-source-lock-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const path of ['effects', 'src']) await mkdir(join(root, 'shaders', path), { recursive: true })
  await writeFile(join(root, 'shaders', 'src', 'real.glsl'), 'float a;\n')
  const linkPath = join(root, 'shaders', 'src', 'alias.glsl')
  try {
    await symlink('real.glsl', linkPath)
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'ENOSYS') return t.skip(`symlinks unavailable: ${error.code}`)
    throw error
  }
  assert.throws(() => sourceLock.computeSourceManifest(root), /Unsupported entry in pinned source tree/)
  assert.throws(() => sourceLock.computePinnedSourceDigest(root), /Unsupported entry in pinned source tree/)
  assert.throws(() => sourceLock.assertPinnedSource(root, '0'.repeat(64)), /Unsupported entry in pinned source tree/)
})

test('sizes are measured in bytes, so multi-byte and empty files hash as written', async (t) => {
  // Break caught: measuring size in UTF-16 code units (text.length) instead of
  // bytes desynchronises the manifest `size` field from the digest's length
  // field for any non-ASCII GLSL comment.
  const root = await mkdtemp(join(tmpdir(), 'noisemaker-source-lock-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const path of ['effects', 'src']) await mkdir(join(root, 'shaders', path), { recursive: true })
  await writeFile(join(root, 'shaders', 'src', 'empty.glsl'), '')
  await writeFile(join(root, 'shaders', 'src', 'multi.glsl'), '\u00e9\n')
  const manifest = sourceLock.computeSourceManifest(root)
  assert.deepEqual(manifest.map((entry) => [entry.path, entry.size]), [
    ['shaders/src/empty.glsl', 0],
    ['shaders/src/multi.glsl', 3],
  ])
  assert.equal(manifest[0].sha256, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(sourceLock.computePinnedSourceDigest(root), 'f9f649142791527428ba0ed1b708bbcbfcd3826311c6ef1cc73aafb14e4e8836')
})

test('PINNED_UPSTREAM_REVISION is a valid 40-character hexadecimal git commit SHA', () => {
  assert.match(sourceLock.PINNED_UPSTREAM_REVISION, /^[0-9a-f]{40}$/)
})

// Non-skipped anti-fabrication anchor: the pin constants must agree with the
// committed manifest of the pinned upstream tree. A hand-edited revision/
// digest pair that does not regenerate the manifest fails here with no
// upstream access at all.
test('committed pinned-source manifest anchors the pin constants', async () => {
  const manifestPath = new URL(`../scripts/upstream/${sourceLock.PINNED_SOURCE_MANIFEST_PATH}`, import.meta.url)
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.equal(manifest.revision, sourceLock.PINNED_UPSTREAM_REVISION)
  assert.deepEqual(manifest.paths, sourceLock.sourcePaths(manifest.entries.some(entry => entry.path === 'hub.json')))
  assert.ok(Array.isArray(manifest.entries) && manifest.entries.length > 0)
  // Entries must be sorted and individually well-formed.
  // Entries must be sorted. Compare labels with an explicit en-US collator for
  // the same reason the module pins one: a bare localeCompare follows the host
  // locale and would assert a different order on a tr_TR machine.
  const sorted = [...manifest.entries].sort((left, right) => new Intl.Collator('en-US').compare(left.path, right.path))
  assert.deepEqual(manifest.entries, sorted)
  for (const entry of manifest.entries) {
    assert.match(entry.path, /^(hub\.json$|shaders\/(effects|src|shared)\/)/)
    assert.equal(typeof entry.size, 'number')
    assert.match(entry.sha256, /^[0-9a-f]{64}$/)
  }
  assert.equal(
    sourceLock.sourceManifestDigest(manifest.entries),
    sourceLock.PINNED_SOURCE_MANIFEST_DIGEST,
    'Committed pinned-source manifest does not digest to PINNED_SOURCE_MANIFEST_DIGEST; regenerate the pin artifacts from the pinned upstream revision.',
  )
})

// Automated anchor: when a real Noisemaker reference checkout is available
// (NM_REFERENCE_ROOT), every committed manifest entry must match the tree
// byte-for-byte and the tree must digest to PINNED_SOURCE_DIGEST. This is
// what makes the pin independently verifiable instead of self-attesting: a
// hand-edited pin bump fails here against any checkout of the named
// revision. Skipped (not failed) in environments without a reference
// checkout, so the suite stays checkout-free by default.
test('pinned source manifest matches the real upstream tree when NM_REFERENCE_ROOT is available', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const root = process.env.NM_REFERENCE_ROOT
  const manifestPath = new URL(`../scripts/upstream/${sourceLock.PINNED_SOURCE_MANIFEST_PATH}`, import.meta.url)
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const computed = sourceLock.computeSourceManifest(root)
  assert.deepEqual(
    computed,
    manifest.entries,
    `Reference checkout at ${root} does not match the committed pinned-source manifest; the pin does not describe this upstream tree.`,
  )
  assert.equal(sourceLock.computePinnedSourceDigest(root), sourceLock.PINNED_SOURCE_DIGEST)
  assert.equal(sourceLock.sourceManifestDigest(computed), sourceLock.PINNED_SOURCE_MANIFEST_DIGEST)
})

// Checkout-free anti-staleness anchor: every compiled canonical kernel record
// carries the sha256 of the exact upstream GLSL bytes it was built from, and
// that hash must match the committed pinned-source manifest entry for the
// same file. If upstream GLSL changes and the kernels are not regenerated,
// these hashes stop matching the manifest and the suite fails here instead of
// silently shipping stale kernels — with no reference checkout required.
test('committed kernel records match the pinned-source manifest hashes', async () => {
  const manifestPath = new URL(`../scripts/upstream/${sourceLock.PINNED_SOURCE_MANIFEST_PATH}`, import.meta.url)
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const manifestByPath = new Map(manifest.entries.map((entry) => [entry.path, entry]))

  const coverageModule = await import('../src/effects/generated/glsl-coverage.js')
  assert.ok(Array.isArray(coverageModule.programCoverage) && coverageModule.programCoverage.length > 0)
  for (const record of coverageModule.programCoverage) {
    const sourcePath = `shaders/effects/${record.effectId}/glsl/${record.file}`
    const entry = manifestByPath.get(sourcePath)
    assert.ok(entry, `Coverage record file ${record.file} is not in the pinned-source manifest`)
    assert.match(record.sourceSha256, /^[0-9a-f]{64}$/, `Coverage record ${record.effectId}:${record.program} is missing its sourceSha256`)
    assert.equal(
      record.sourceSha256,
      entry.sha256,
      `Committed kernel ${record.effectId}:${record.program} was not built from the pinned bytes of ${sourcePath}; regenerate the canonical kernels.`,
    )
    assert.equal(record.sourceBytes, entry.size)
  }

  // Every pinned GLSL/fragment source that the port compiles must be
  // accounted for by a coverage record, so a manifest-only drift (effect
  // added/removed upstream) cannot hide an unported kernel change in either
  // direction. Only current snapshot exclusions and shared include fragments
  // under _shared/ (which compile-glsl.js never records as effect programs)
  // are outside this check.
  const snapshot = await import('../src/effects/generated/upstream-snapshot.js')
  const excludedIds = new Set(Object.values(snapshot.excludedEffects).flat())
  const eligible = new Set(snapshot.effectRecords.map((record) => record.id))
  const covered = new Set(coverageModule.programCoverage.map((record) => `shaders/effects/${record.effectId}/glsl/${record.file}`))
  for (const entry of manifest.entries) {
    if (!/\.(glsl|frag)$/.test(entry.path)) continue
    if (entry.path.includes('/_shared/') || entry.path.startsWith('shaders/shared/')) continue
    const match = entry.path.match(/^shaders\/effects\/([^/]+\/[^/]+)\//)
    assert.ok(match, `Unexpected pinned source layout: ${entry.path}`)
    if (excludedIds.has(match[1])) continue
    assert.ok(eligible.has(match[1]), `Pinned source ${entry.path} belongs to an effect the snapshot does not carry`)
    assert.ok(covered.has(entry.path), `Pinned upstream source ${entry.path} has no committed kernel coverage record`)
  }
})

function assertDocumentSourceReference(text, document, revision = sourceLock.PINNED_UPSTREAM_REVISION) {
  const reference = text.match(/Noisemaker revision identified by `UPSTREAM_REVISION` in \[[^\]]+\]\(([^)]+)\)/)
  assert.ok(reference, `${document} must identify the generated upstream revision`)
  const snapshot = new URL('../src/effects/generated/upstream-snapshot.js', import.meta.url)
  assert.equal(new URL(reference[1], new URL(document, import.meta.url)).href, snapshot.href,
    `${document} must link to the shipped upstream snapshot`)
  const named = [...text.matchAll(/Noisemaker revision `([0-9a-f]{7,40})`/g)].map((match) => match[1])
  assert.ok(named.every(value => value === revision), `${document} names a stale Noisemaker revision`)
}

test('README and docs/EFFECTS.md resolve the pinned revision through the shipped snapshot', async () => {
  const snapshot = await import('../src/effects/generated/upstream-snapshot.js')
  assert.equal(snapshot.UPSTREAM_REVISION, sourceLock.PINNED_UPSTREAM_REVISION)
  for (const document of ['../README.md', '../docs/EFFECTS.md']) {
    const text = await readFile(new URL(document, import.meta.url), 'utf8')
    assertDocumentSourceReference(text, document)
  }
})

test('document source references survive a pin move and reject stale claims or broken relative links', () => {
  const reference = path => `Noisemaker revision identified by \`UPSTREAM_REVISION\` in [the generated snapshot](${path})`
  const nextRevision = 'b'.repeat(40)
  const readme = reference('src/effects/generated/upstream-snapshot.js')
  const effects = reference('../src/effects/generated/upstream-snapshot.js')
  assert.doesNotThrow(() => assertDocumentSourceReference(readme, '../README.md', nextRevision))
  assert.doesNotThrow(() => assertDocumentSourceReference(effects, '../docs/EFFECTS.md', nextRevision))
  assert.throws(() => assertDocumentSourceReference(effects, '../README.md'), /shipped upstream snapshot/)
  assert.throws(() => assertDocumentSourceReference(readme, '../docs/EFFECTS.md'), /shipped upstream snapshot/)
  assert.throws(() => assertDocumentSourceReference(`${readme}; Noisemaker revision \`${sourceLock.PINNED_UPSTREAM_REVISION}\``,
    '../README.md', nextRevision), /stale Noisemaker revision/)
  assert.throws(() => assertDocumentSourceReference(reference('https://example.com/snapshot.js'), '../README.md'),
    /shipped upstream snapshot/)
})
