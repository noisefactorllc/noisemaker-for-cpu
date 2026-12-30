import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { accessSync, constants, readFileSync } from 'node:fs'
import test from 'node:test'

import { sourceEffectIds } from '../src/effects/generated/upstream-snapshot.js'
import { buildSummary, classifyCase, runSummary, selectCases } from '../scripts/parity/summary.js'
import { compareRgba8, ITERATED_SKIP_IDS } from '../scripts/parity/lib.js'

const ENTRYPOINT = 'scripts/parity-summary'

test('parity-summary entrypoint exists and is executable', () => {
  accessSync(ENTRYPOINT, constants.X_OK)
  const source = readFileSync(ENTRYPOINT, 'utf8')
  assert.match(source, /runSummary/)
})

test('authority manifest includes the reactive and mesh effects', () => {
  assert.equal(sourceEffectIds.length, 403)
  for (const excluded of ['synth/roll', 'synth/scope', 'synth/spectrum', 'render/meshLoader', 'render/meshRender']) {
    assert.ok(sourceEffectIds.includes(excluded), `${excluded} must stay an expected case`)
  }
})

test('selectCases accepts both documented spellings and rejects unknown ids', () => {
  assert.deepEqual(selectCases(['filter/crt', 'filter__adjust']), ['filter/crt', 'filter/adjust'])
  assert.throws(() => selectCases(['notAnEffect']), /not one of the 403 authority-manifest effect IDs/)
  assert.throws(() => selectCases(['filter/bc']), /not one of the 403/)
})

test('classifyCase maps the excluded effects, skip policy, and unexplained holes', () => {
  assert.deepEqual(
    classifyCase({ id: 'synth/roll', inRegistry: false, hasGolden: false, skipPolicy: false }),
    { id: 'synth/roll', verdict: 'missing', reason: 'excluded from this port (upstream reactive/mesh effect; no CPU implementation)' },
  )
  assert.equal(
    classifyCase({ id: 'points/buddhabrot', inRegistry: true, hasGolden: false, skipPolicy: true }).verdict,
    'skip',
  )
  assert.equal(
    classifyCase({ id: 'filter/crt', inRegistry: true, hasGolden: false, skipPolicy: false }).verdict,
    'missing',
  )
  assert.equal(
    classifyCase({ id: 'filter/crt', inRegistry: true, hasGolden: true, skipPolicy: false }).verdict,
    'render',
  )
  assert.throws(() => classifyCase({ id: 'filter/bc', inRegistry: false, hasGolden: true, skipPolicy: false }), /not an authority case/)
})

test('buildSummary arithmetic satisfies the closure contract invariants', () => {
  const rendered = [
    { exact: true, pass: true },
    { exact: false, pass: true },
    { exact: false, pass: false },
  ]
  const summary = buildSummary(rendered, [{ id: 'a' }], [{ id: 'b' }], { size: 8, time: 0.25, seed: 1, tolerance: 2 })
  assert.equal(summary.expected, 5)
  assert.equal(summary.executed, summary.exact + summary.strict + summary.fail)
  assert.equal(summary.expected, summary.executed + summary.skip + summary.missing)
  assert.deepEqual(
    ['near', 'defer'].map((key) => summary[key]),
    [0, 0],
  )
})

test('buildSummary counts a reviewed NEAR result separately from numerical passes and failures', () => {
  const summary = buildSummary([
    { exact: true, pass: true },
    { exact: false, pass: true },
    { exact: false, pass: false, near: { accepted: true } },
    { exact: false, pass: false },
  ], [], [], { size: 8, time: 0.25, seed: 1, tolerance: 2 })
  assert.deepEqual(
    [summary.expected, summary.executed, summary.exact, summary.strict, summary.near, summary.fail],
    [4, 4, 1, 1, 1, 1],
  )
})

test('entrypoint run on one case emits a PARITY-SUMMARY last line', () => {
  const stdout = execFileSync(process.execPath, [ENTRYPOINT, 'filter/adjust'], { encoding: 'utf8' })
  const lastLine = stdout.trimEnd().split('\n').pop()
  assert.match(lastLine, /^PARITY-SUMMARY /)
  const summary = JSON.parse(lastLine.replace(/^PARITY-SUMMARY /, ''))
  assert.equal(summary.expected, 1)
  assert.equal(summary.executed, 1)
  assert.equal(summary.skip, 0)
  assert.equal(summary.missing, 0)
  assert.deepEqual([summary.near, summary.defer], [0, 0])
})

test('entrypoint runs a former excluded case (synth/roll) through its fixture to an executed verdict', () => {
  const stdout = execFileSync(process.execPath, [ENTRYPOINT, 'synth/roll'], { encoding: 'utf8' })
  const lastLine = stdout.trimEnd().split('\n').pop()
  const summary = JSON.parse(lastLine.replace(/^PARITY-SUMMARY /, ''))
  assert.equal(summary.expected, 1)
  assert.equal(summary.executed, 1)
  assert.equal(summary.skip, 0)
  assert.equal(summary.missing, 0)
  assert.deepEqual([summary.near, summary.defer, summary.fail], [0, 0, 0])
})

test('no case is skipped, and the former skip synth/navierStokes renders against its golden', () => {
  assert.deepEqual([...ITERATED_SKIP_IDS], [])
  const stdout = execFileSync(process.execPath, [ENTRYPOINT, 'synth/navierStokes'], { encoding: 'utf8' })
  const lastLine = stdout.trimEnd().split('\n').pop()
  const summary = JSON.parse(lastLine.replace(/^PARITY-SUMMARY /, ''))
  assert.deepEqual([summary.expected, summary.executed, summary.skip, summary.near, summary.fail, summary.exact], [1, 1, 0, 0, 0, 1])
  assert.match(stdout, /^EXACT synth\/navierStokes /m)
})

test('entrypoint grades the default points/lenia fixture against its authority golden', () => {
  const stdout = execFileSync(process.execPath, [ENTRYPOINT, 'points/lenia'], { encoding: 'utf8' })
  const lastLine = stdout.trimEnd().split('\n').pop()
  const summary = JSON.parse(lastLine.replace(/^PARITY-SUMMARY /, ''))
  assert.deepEqual([summary.expected, summary.executed, summary.exact, summary.skip, summary.fail], [1, 1, 1, 0, 0])
})

test('entrypoint fails loudly on an unknown case id', () => {
  assert.throws(() => execFileSync(process.execPath, [ENTRYPOINT, 'filter/bc'], { encoding: 'utf8' }), /not one of the 403/)
})

test('runSummary rejects non-contract tolerance values', async () => {
  await assert.rejects(() => runSummary({ tolerance: 3 }), /enforces the published ±2 contract/)
})

test('entrypoint rejects a widened tolerance instead of counting passes', () => {
  assert.throws(() => execFileSync(process.execPath, [ENTRYPOINT, '--tolerance', '3', 'filter/adjust'], { encoding: 'utf8' }), /enforces the published ±2 contract/)
})

test('buildSummary keeps near mutually exclusive with exact and strict', () => {
  // A reviewed near record is only meaningful when the numerical comparison did not
  // pass; a passing result that also carries one must not be counted twice.
  const summary = buildSummary([
    { exact: true, pass: true, near: { accepted: true } },
    { exact: false, pass: true, near: { accepted: true } },
    { exact: false, pass: false, near: { accepted: true } },
  ], [], [], { size: 8, time: 0.25, seed: 1, tolerance: 2 })
  assert.deepEqual(
    [summary.executed, summary.exact, summary.strict, summary.near, summary.fail],
    [3, 1, 1, 1, 0],
  )
  assert.equal(summary.exact + summary.strict + summary.near + summary.fail, summary.executed)
})

test('buildSummary closure holds for any mix of executed, skipped, and missing cases', () => {
  const rendered = [
    { exact: true, pass: true, reference: { provenance: 'recorded' } },
    { exact: false, pass: true, reference: { provenance: 'recorded' } },
    { exact: false, pass: false, reference: { provenance: 'unknown' } },
  ]
  const skipped = [{ id: 's1' }, { id: 's2' }]
  const missing = [{ id: 'm1' }]
  const summary = buildSummary(rendered, skipped, missing, { size: 8, time: 0.25, seed: 1, tolerance: 2 })
  assert.equal(summary.expected, rendered.length + skipped.length + missing.length)
  assert.equal(summary.expected, summary.executed + summary.skip + summary.missing)
  assert.equal(summary.exact + summary.strict + summary.near + summary.fail, summary.executed)
  assert.equal(summary.defer, 0)
  // Provenance partitions the whole manifest: recorded + unknown === expected.
  assert.deepEqual(summary.referenceProvenance, { recorded: 2, unknown: 4 })
  assert.equal(summary.referenceProvenance.recorded + summary.referenceProvenance.unknown, summary.expected)
})

test('buildSummary reports an empty run without inventing counts', () => {
  const summary = buildSummary([], [], [], { size: 8, time: 0.25, seed: 1, tolerance: 2 })
  assert.deepEqual(
    [summary.expected, summary.executed, summary.exact, summary.strict, summary.near, summary.fail, summary.skip, summary.missing],
    [0, 0, 0, 0, 0, 0, 0, 0],
  )
  assert.deepEqual(summary.referenceProvenance, { recorded: 0, unknown: 0 })
})

test('buildSummary does not mutate the evidence it is given', () => {
  const rendered = Object.freeze([Object.freeze({ exact: true, pass: true })])
  const skipped = Object.freeze([Object.freeze({ id: 's1' })])
  const missing = Object.freeze([])
  const summary = buildSummary(rendered, skipped, missing, { size: 8, time: 0.25, seed: 1, tolerance: 2 })
  assert.deepEqual([summary.expected, summary.exact, summary.skip], [2, 1, 1])
  assert.deepEqual([rendered.length, skipped.length, missing.length], [1, 1, 0])
})

test('buildSummary passes meta through verbatim', () => {
  const meta = { size: 16, time: 0.5, seed: 7, tolerance: 2 }
  const summary = buildSummary([], [], [], meta)
  assert.deepEqual([summary.size, summary.time, summary.seed, summary.tolerance], [16, 0.5, 7, 2])
})

test('classifyCase rejects a non-authority id whichever registry evidence is supplied', () => {
  for (const inRegistry of [true, false]) {
    assert.throws(
      () => classifyCase({ id: 'filter/bc', inRegistry, hasGolden: false, skipPolicy: false }),
      /not an authority case/,
      `inRegistry=${inRegistry} must still be rejected`,
    )
  }
})

test('classifyCase never reports a golden-less registry effect as renderable', () => {
  const hole = classifyCase({ id: 'filter/crt', inRegistry: true, hasGolden: false, skipPolicy: false })
  assert.deepEqual(Object.keys(hole).sort(), ['id', 'reason', 'verdict'])
  assert.equal(hole.verdict, 'missing')
  assert.match(hole.reason, /no authority golden/)
  // A skip policy is only consulted when there is no golden to compare against.
  assert.equal(
    classifyCase({ id: 'points/buddhabrot', inRegistry: true, hasGolden: true, skipPolicy: true }).verdict,
    'render',
  )
})

test('selectCases deduplicates both spellings, preserves order, and leaves the input intact', () => {
  const requested = ['filter__adjust', 'filter/crt', 'filter/adjust']
  assert.deepEqual(selectCases(requested), ['filter/adjust', 'filter/crt'])
  assert.deepEqual(requested, ['filter__adjust', 'filter/crt', 'filter/adjust'])
  assert.deepEqual(selectCases([]), [])
})

test('selectCases rejects malformed spellings instead of normalizing them', () => {
  for (const bad of ['', ' filter/adjust', 'filter/adjust/', 'filter/crt/a__b', '__']) {
    assert.throws(() => selectCases([bad]), /not one of the 403/, JSON.stringify(bad))
  }
})

test('selectCases returns a copy so a caller cannot corrupt the manifest', () => {
  const first = selectCases(['filter/adjust'])
  first.push('synth/roll')
  assert.deepEqual(selectCases(['filter/adjust']), ['filter/adjust'])
})

test('compareRgba8 treats the ±2 boundary as inclusive and one byte more as a failure', () => {
  const reference = Uint8Array.from([10, 20, 30, 40])
  const atBoundary = compareRgba8(Uint8Array.from([10, 18, 30, 42]), reference, 2)
  assert.deepEqual(
    [atBoundary.exact, atBoundary.pass, atBoundary.maxError, atBoundary.channelsOverTolerance],
    [false, true, 2, 0],
  )
  const pastBoundary = compareRgba8(Uint8Array.from([10, 17, 30, 40]), reference, 2)
  assert.deepEqual(
    [pastBoundary.pass, pastBoundary.maxError, pastBoundary.channelsOverTolerance, pastBoundary.differingChannels],
    [false, 3, 1, 1],
  )
  const exact = compareRgba8(Uint8Array.from(reference), reference, 2)
  assert.deepEqual([exact.exact, exact.pass, exact.maxError, exact.differingChannels], [true, true, 0, 0])
})

test('compareRgba8 rejects mismatched lengths rather than comparing a prefix', () => {
  assert.throws(
    () => compareRgba8(Uint8Array.from([1, 2, 3, 4]), Uint8Array.from([1, 2, 3]), 2),
    /matching RGBA lengths/,
  )
})

test('runSummary rejects every tolerance outside the published contract', async () => {
  for (const tolerance of [0, 1, 1.9, 2.1, 3, -1, Number.NaN]) {
    await assert.rejects(
      () => runSummary({ tolerance }),
      /enforces the published ±2 contract/,
      `tolerance ${tolerance} must be rejected`,
    )
  }
})

test('runSummary collapses duplicate request spellings into one expected case', async () => {
  const { summary } = await runSummary({ requested: ['filter__adjust', 'filter/adjust'] })
  assert.deepEqual(
    [summary.expected, summary.executed, summary.missing, summary.skip, summary.near],
    [1, 1, 0, 0, 0],
  )
})

test('consecutive runSummary calls do not leak state into each other', async () => {
  const first = await runSummary({ requested: ['filter/adjust'] })
  const second = await runSummary({ requested: ['synth/roll'] })
  const third = await runSummary({ requested: ['filter/adjust'] })
  assert.deepEqual([first.summary.expected, second.summary.expected], [1, 1])
  assert.deepEqual(second.summary.referenceProvenance, { recorded: 1, unknown: 0 })
  assert.deepEqual(first.summary, third.summary)
  assert.deepEqual(first.rendered.map((result) => result.id), ['filter/adjust'])
})

test('emitted comparisons carry reference provenance and the summary aggregates it', () => {
  const stdout = execFileSync(process.execPath, [ENTRYPOINT, 'filter/adjust'], { encoding: 'utf8' })
  const lines = stdout.trimEnd().split('\n')
  assert.match(lines[0], /^candidate [0-9a-f]{40}$/)
  assert.match(lines[1], /^Reference provenance: 1 recorded, 0 unknown/)
  assert.match(lines[2], /reference=parity\/goldens\/defaults\/filter__adjust\.golden\.png sha256=[0-9a-f]{64} provenance=recorded/)
  const summary = JSON.parse(lines[lines.length - 1].replace(/^PARITY-SUMMARY /, ''))
  assert.deepEqual(summary.referenceProvenance, { recorded: 1, unknown: 0 })
})
