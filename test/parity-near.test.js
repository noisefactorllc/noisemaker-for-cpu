import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { CpuRenderer, Surface, createDefaultRegistry, kernelFactories } from '../src/index.js'
import { readPng } from '../src/node/png.js'
import { reviewedNearComparison, validateNearReview } from '../scripts/parity/near.js'
import { runSummary } from '../scripts/parity/summary.js'
import { sourceEffectIds, UPSTREAM_REVISION } from '../src/effects/generated/upstream-snapshot.js'
import { evaluateReleaseGate } from '../scripts/parity/release-gate.js'

const id = 'points/buddhabrot'
const meta = { size: 8, time: 0.25, seed: 1, tolerance: 2 }
const authorityRevision = '0bd35aa1adf866a17d22f4cbff1a3d0597625f7c'
const fixture = await readFile(new URL('../parity/upstream-defaults/points__buddhabrot.dsl', import.meta.url), 'utf8')
const goldenPath = new URL('../parity/goldens/defaults/points__buddhabrot.golden.png', import.meta.url)
const golden = await readPng(goldenPath)
const reference = {
  image: 'parity/goldens/defaults/points__buddhabrot.golden.png',
  sha256: createHash('sha256').update(await readFile(goldenPath)).digest('hex'),
  captureRevision: '2026-12-17-m4-metal-webgl2-0bd35aa1',
  provenance: 'recorded',
}

// Signed differences measured from the reviewed CPU frame and authority read surface.
const deltas = [
  [28, 5], [29, 5], [30, 5], [32, 7], [33, 6], [34, 6],
  [92, 6], [93, 6], [94, 7], [96, 4], [97, 5], [98, 5],
  [124, 8], [125, 8], [126, 8], [192, 6], [193, 7], [194, 6],
  [220, 11], [221, 12], [222, 12], [224, 6], [225, 6], [226, 6],
  [252, 5], [253, 5], [254, 5],
]
function candidate() {
  const bytes = Uint8Array.from(golden.data)
  for (const [index, difference] of deltas) bytes[index] += difference
  return bytes
}
const compare = (overrides = {}) => reviewedNearComparison({ id, actual: candidate(), source: fixture, meta, reference, authorityRevision, ...overrides })

test('NEAR acceptance binds the current physical authority proof and rejects altered readbacks', async () => {
  const review = await compare()
  assert.equal(review.authorityCapture?.sourceRevision, authorityRevision)
  assert.equal(review.authorityCapture.independentRenderers, 2)
  assert.equal(review.authorityCapture.readsPerRenderer, 2)
  const manifest = JSON.parse(await readFile(new URL('../parity/goldens/provenance.json', import.meta.url), 'utf8'))
  const recorded = manifest.goldens['defaults/points__buddhabrot.golden.png'].captureRecord
  assert.equal(review.authorityCapture.sourceRevision, recorded.sourceRevision)
  assert.equal(review.authorityCapture.fixtureSha256, recorded.fixtureSha256)
  assert.equal(review.authorityCapture.startedAt, recorded.startedAt)
  assert.equal(review.authorityCapture.completedAt, recorded.completedAt)
  assert.equal(review.authorityCapture.sourceFilesVerified, recorded.sourceFilesVerified)
  assert.deepEqual(review.authorityCapture.readbacks[0], recorded.readbacks[0])
  const changed = structuredClone(review)
  changed.authorityCapture.readbacks[0].independentSha256 = '0'.repeat(64)
  assert.equal(validateNearReview(id, changed, { ...meta, sourceRevision: authorityRevision }), false)
})

test('reviewed buddhabrot NEAR reports both surface bounds without converting it to a strict pass', async () => {
  const review = await compare()
  assert.equal(review.accepted, true)
  assert.equal(review.candidateSha256, '569305be852a45aac36318eb9e366a4ac6742d0ed4e691cae69e1f20d94141ad')
  assert.deepEqual(review.surfaces.map((surface) => [
    surface.surface, surface.maxError, surface.meanError, surface.differingChannels,
    surface.channelsOverTolerance, surface.differingPixels,
  ]), [
    ['global_o0_read', 12, 0.6953125, 27, 27, 9],
    ['global_o0_write', 19, 0.8515625, 27, 27, 9],
  ])
  assert.ok(validateNearReview(id, review, { ...meta, sourceRevision: authorityRevision }))
})

test('reviewed NEAR rejects another fixture, authority, reference, or capture protocol', async () => {
  for (const overrides of [
    { source: `${fixture}\n` },
    { authorityRevision: 'different-authority' },
    { reference: { ...reference, sha256: '0'.repeat(64) } },
    { reference: { ...reference, provenance: 'unknown' } },
    { meta: { ...meta, time: 0.5 } },
    { meta: { ...meta, size: 16 } },
    { meta: { ...meta, seed: 2 } },
    { meta: { ...meta, tolerance: 3 } },
    { meta: { ...meta, oneShot: 'ready' } },
  ]) assert.equal(await compare(overrides), null)
})

test('reviewed NEAR accepts the fixture through a CRLF checkout and nothing else', async () => {
  const lf = fixture.replace(/\r\n/g, '\n')
  assert.equal((await compare({ source: lf })).accepted, true)
  assert.equal((await compare({ source: lf.replace(/\n/g, '\r\n') })).accepted, true)
  assert.equal(await compare({ source: lf.replace(/\n/g, '\r') }), null)
  assert.equal(await compare({ source: `${lf}\r\n` }), null)
})

test('reviewed NEAR rejects new pixels, larger differences, and alpha changes', async () => {
  for (const index of [0, 220, 35]) {
    const actual = candidate()
    actual[index] += 1
    assert.equal(await compare({ actual }), null)
  }
  assert.equal(await compare({ id: 'filter/crt' }), null)
  assert.equal(await compare({ id: 'synth/navierStokes' }), null)
})

test('NEAR evidence must retain both complete surface measurements and their bounds', async () => {
  const review = await compare()
  for (const mutate of [
    (value) => value.surfaces.pop(),
    (value) => { value.surfaces[1].maxError = 20 },
    (value) => { value.surfaces[0].pixels[0] = 9 },
    (value) => { value.protocol.frames = 59 },
    (value) => { value.candidateSha256 = '0'.repeat(64) },
  ]) {
    const changed = structuredClone(review)
    mutate(changed)
    assert.equal(validateNearReview(id, changed, { ...meta, sourceRevision: authorityRevision }), false)
  }
  assert.equal(validateNearReview(id, review, { ...meta, time: 0.5, sourceRevision: authorityRevision }), false)
})

test('reviewed NEAR evidence stays valid when the candidate pin moves past its recorded authority', async () => {
  const review = await compare()
  assert.ok(validateNearReview(id, review, { ...meta, sourceRevision: 'd0ed94ae19cca7328bc7d6b28902712a0838e1a9' }))
  const changed = structuredClone(review)
  changed.authorityCapture.sourceRevision = 'd0ed94ae19cca7328bc7d6b28902712a0838e1a9'
  assert.equal(validateNearReview(id, changed, { ...meta, sourceRevision: 'd0ed94ae19cca7328bc7d6b28902712a0838e1a9' }), false)
})

test('release gate accepts the reviewed NEAR evidence and rejects altered or absent evidence', async () => {
  const review = await compare()
  const flock = (await runSummary({ requested: ['points/flock'] })).rendered[0].near
  assert.equal(flock.accepted, true)
  const lines = sourceEffectIds.map((caseId) => {
    if (caseId === id) return `NEAR ${id} review=${JSON.stringify(review)}`
    if (caseId === 'points/flock') return `NEAR ${caseId} review=${JSON.stringify(flock)}`
    return `EXACT ${caseId}`
  })
  lines.push(`PARITY-SUMMARY ${JSON.stringify({
    sourceRevision: UPSTREAM_REVISION, ...meta,
    expected: sourceEffectIds.length, executed: sourceEffectIds.length, exact: sourceEffectIds.length - 2, strict: 0, near: 2,
    defer: 0, skip: 0, fail: 0, missing: 0,
  })}`)
  const output = `${lines.join('\n')}\n`
  const policy = { declaredSkips: [], acceptedFailures: [] }
  assert.deepEqual(evaluateReleaseGate(output, policy).errors, [])
  assert.equal(evaluateReleaseGate(output.replace(`"sourceRevision":"${UPSTREAM_REVISION}"`, '"sourceRevision":"c4f7cdd7656eb3e3ca8ced6624f19d6474607de8"'), policy).ok, false)
  // A review bound to another authority than the pinned one never qualifies.
  assert.equal(evaluateReleaseGate(output.replace(`"authorityRevision":"${authorityRevision}"`, '"authorityRevision":"d0ed94ae19cca7328bc7d6b28902712a0838e1a9"'), policy).ok, false)
  assert.equal(evaluateReleaseGate(output.replace('"maxError":19', '"maxError":20'), policy).ok, false)
  assert.equal(evaluateReleaseGate(output.replace('"maxError":203', '"maxError":204'), policy).ok, false)
  assert.equal(evaluateReleaseGate(output.replace(/^NEAR points\/buddhabrot.*$/m, `NEAR ${id}`), policy).ok, false)
  assert.equal(evaluateReleaseGate(output.replace(/^NEAR points\/flock.*$/m, 'NEAR points/flock'), policy).ok, false)
  assert.equal(evaluateReleaseGate(output.replace('"seed":1', '"seed":2'), policy).ok, false)
  // One case's review never qualifies another case.
  assert.equal(evaluateReleaseGate(output.replace(/^NEAR points\/flock review=.*$/m, `NEAR points/flock review=${JSON.stringify(review)}`), policy).ok, false)
})

test('buddhabrot summary renders the unchanged candidate and reports one reviewed NEAR case', async () => {
  const result = await runSummary({ requested: [id] })
  assert.deepEqual([
    result.summary.expected, result.summary.executed, result.summary.exact,
    result.summary.strict, result.summary.near, result.summary.skip, result.summary.fail,
  ], [1, 1, 0, 0, 1, 0, 0])
  assert.equal(result.rendered[0].pass, false)
  assert.equal(result.rendered[0].near.candidateSha256, '569305be852a45aac36318eb9e366a4ac6742d0ed4e691cae69e1f20d94141ad')
  assert.match(result.lines[1], /^NEAR points\/buddhabrot max=12 .*channels>2=27 .*review=/)
})

test('navierStokes integer vortex hashes match the reference exactly without a NEAR policy', async () => {
  const result = await runSummary({ requested: ['synth/navierStokes'] })
  assert.deepEqual([
    result.summary.expected, result.summary.executed, result.summary.exact,
    result.summary.strict, result.summary.near, result.summary.skip, result.summary.fail,
  ], [1, 1, 1, 0, 0, 0, 0])
  const [rendered] = result.rendered
  assert.equal(rendered.pass, true)
  assert.equal(rendered.exact, true)
  assert.equal(rendered.maxError, 0)
  assert.equal(rendered.differingChannels, 0)
  assert.equal(rendered.near, undefined)
  assert.match(result.lines[1], /^EXACT synth\/navierStokes /)
})

test('navierStokes cannot fall back to a NEAR policy for altered bytes or references', async () => {
  const source = await readFile(new URL('../parity/upstream-defaults/synth__navierStokes.dsl', import.meta.url), 'utf8')
  const goldenUrl = new URL('../parity/goldens/defaults/synth__navierStokes.golden.png', import.meta.url)
  const navierGolden = await readPng(goldenUrl)
  const navierReference = {
    image: 'parity/goldens/defaults/synth__navierStokes.golden.png',
    sha256: createHash('sha256').update(await readFile(goldenUrl)).digest('hex'),
    captureRevision: '2026-12-11-m4-metal-webgl2-74aae7c5',
    provenance: 'recorded',
  }
  const blank = new Surface(8, 8)
  blank.format = 'rgba16f'
  const actual = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories }).render(source, {
    width: 8, height: 8, time: 0.25, seed: 1, externalTextures: { imageTex: blank, textTex: blank }, oneShot: 'initial',
  }).toRgba8()
  const base = { id: 'synth/navierStokes', source, meta, reference: navierReference, authorityRevision }
  assert.equal(createHash('sha256').update(actual).digest('hex'), '26d0e58554fe9c7528b0786d3248c0d70dcbb13829f21d6251dbcae50c3a31b2')
  assert.deepEqual([...actual], [...navierGolden.data])
  assert.equal(await reviewedNearComparison({ ...base, actual }), null)
  for (const index of [0, 28, 31]) {
    const changed = Uint8Array.from(actual)
    changed[index] += 1
    assert.equal(await reviewedNearComparison({ ...base, actual: changed }), null)
  }
  assert.equal(await reviewedNearComparison({ ...base, actual: Uint8Array.from(navierGolden.data) }), null)
  assert.equal(await reviewedNearComparison({ ...base, actual, reference: { ...navierReference, provenance: 'unknown' } }), null)
  assert.equal(await reviewedNearComparison({ ...base, actual, source: `${source}\n` }), null)
  assert.equal(await reviewedNearComparison({ ...base, actual, meta: { ...meta, time: 0.5 } }), null)
})

// A PARITY-SUMMARY payload that parses as JSON but is falsy (`null`, `0`, `false`,
// `""`) carries no counts, pin, or tolerance. Every case still grades EXACT here,
// so only the summary cross-check can catch it; a truthiness guard would skip that
// check and the gate would read as a pass.
test('a summary line that parses to a falsy value fails the gate instead of passing it', async () => {
  const review = await compare()
  const flock = (await runSummary({ requested: ['points/flock'] })).rendered[0].near
  const lines = sourceEffectIds.map((caseId) => {
    if (caseId === id) return `NEAR ${id} review=${JSON.stringify(review)}`
    if (caseId === 'points/flock') return `NEAR ${caseId} review=${JSON.stringify(flock)}`
    return `EXACT ${caseId}`
  })
  const honest = `${lines.join('\n')}\nPARITY-SUMMARY ${JSON.stringify({
    sourceRevision: UPSTREAM_REVISION, ...meta,
    expected: sourceEffectIds.length, executed: sourceEffectIds.length, exact: sourceEffectIds.length - 2, strict: 0, near: 2,
    defer: 0, skip: 0, fail: 0, missing: 0,
  })}\n`
  const policy = { declaredSkips: [], acceptedFailures: [] }
  assert.equal(evaluateReleaseGate(honest, policy).ok, true)
  for (const payload of ['null', '0', 'false', '""']) {
    const result = evaluateReleaseGate(honest.replace(/^PARITY-SUMMARY .*$/m, `PARITY-SUMMARY ${payload}`), policy)
    assert.equal(result.ok, false, `PARITY-SUMMARY ${payload} must not pass the gate`)
    assert.ok(result.errors.includes('PARITY-SUMMARY expected=undefined, expected 403'), result.errors.join('\n'))
    assert.ok(result.errors.includes('PARITY-SUMMARY tolerance=undefined, the contract is 2'), result.errors.join('\n'))
    assert.ok(result.errors.some((error) => /^PARITY-SUMMARY sourceRevision=undefined, expected the candidate pin/.test(error)), result.errors.join('\n'))
  }
})

// The reviewed bytes are the only qualifying frame: a new difference introduced
// exactly at the tolerance bound, a one-step alpha change, and a short frame are
// each rejected rather than absorbed by the tolerance.
test('NEAR evidence rejects a difference at the bound, an alpha change, and a short frame', async () => {
  const within = candidate()
  within[0] += 2
  assert.equal(await compare({ actual: within }), null, 'a channel exactly at the bound is a new pixel difference')
  const alpha = candidate()
  alpha[3] = 254
  assert.equal(await compare({ actual: alpha }), null, 'alpha never tolerates a difference')
  const truncated = candidate().subarray(0, candidate().length - 4)
  assert.equal(await compare({ actual: truncated }), null, 'a short frame never qualifies')
})
