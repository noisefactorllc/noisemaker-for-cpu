import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { sourceEffectIds, UPSTREAM_REVISION } from '../src/effects/generated/upstream-snapshot.js'
import { evaluateReleaseGate, parseArgs } from '../scripts/parity/release-gate.js'

const DECLARED_SKIPS = []
const ACCEPTED_FAILURES = []
const POLICY = { declaredSkips: DECLARED_SKIPS, acceptedFailures: ACCEPTED_FAILURES }

// A summary output shaped like the real weekly run: every authority case
// graded, no skip, and no accepted failure.
function summaryOutput({ verdicts = {}, counts = {}, drop = [], extra = [], strip = [] } = {}) {
  const lines = ['Reference provenance: 0 recorded, 403 unknown']
  const tally = { expected: 0, executed: 0, exact: 0, strict: 0, near: 0, defer: 0, skip: 0, fail: 0, missing: 0 }
  for (const id of sourceEffectIds) {
    if (drop.includes(id)) continue
    let verdict = verdicts[id]
    if (!verdict) verdict = DECLARED_SKIPS.includes(id) ? 'SKIP' : ACCEPTED_FAILURES.includes(id) ? 'FAIL' : 'EXACT'
    tally.expected += 1
    if (verdict === 'EXACT') { tally.exact += 1; tally.executed += 1 }
    if (verdict === 'STRICT') { tally.strict += 1; tally.executed += 1 }
    if (verdict === 'FAIL') { tally.fail += 1; tally.executed += 1 }
    if (verdict === 'SKIP') tally.skip += 1
    if (verdict === 'MISSING') tally.missing += 1
    lines.push(verdict === 'FAIL'
      ? `FAIL ${id} max=80 mean=5.0391 channels>2=88 (fixture=parity/upstream-defaults/x.dsl)`
      : `${verdict} ${id} (synthetic)`)
  }
  lines.push(...extra)
  const summary = { sourceRevision: UPSTREAM_REVISION, size: 8, time: 0.25, seed: 1, tolerance: 2, ...tally, ...counts }
  for (const key of strip) delete summary[key]
  lines.push(`PARITY-SUMMARY ${JSON.stringify(summary)}`)
  return `${lines.join('\n')}\n`
}

test('the real-shaped summary (no skip, no failure, 0 missing) passes', () => {
  const result = evaluateReleaseGate(summaryOutput(), POLICY)
  assert.deepEqual(result.errors, [])
  assert.equal(result.ok, true)
  assert.deepEqual(result.counts, { reported: 403, missing: 0, skip: 0, fail: 0 })
})

test('a MISSING case fails the gate even when its counts are consistent', () => {
  const result = evaluateReleaseGate(summaryOutput({ verdicts: { 'synth/roll': 'MISSING' } }), POLICY)
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => /^MISSING synth\/roll/.test(error)), result.errors.join('\n'))
  assert.ok(result.errors.some((error) => /missing=1, expected 0/.test(error)), result.errors.join('\n'))
})

test('an undeclared skip fails the gate', () => {
  const result = evaluateReleaseGate(summaryOutput({ verdicts: { 'filter/adjust': 'SKIP' } }), POLICY)
  assert.equal(result.ok, false)
  assert.ok(result.errors.includes('SKIP filter/adjust is not in the declared skip set'), result.errors.join('\n'))
})

test('a declared skip that is graded fails until the declaration drops it', () => {
  const policy = { declaredSkips: ['synth/navierStokes'], acceptedFailures: ACCEPTED_FAILURES }
  const result = evaluateReleaseGate(summaryOutput({ verdicts: { 'synth/navierStokes': 'EXACT' } }), policy)
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => /^declared skip synth\/navierStokes was reported EXACT/.test(error)), result.errors.join('\n'))
})

test('any unaccepted failure fails the gate', () => {
  for (const id of ['filter/adjust', 'filter/crt']) {
    const result = evaluateReleaseGate(summaryOutput({ verdicts: { [id]: 'FAIL' } }), POLICY)
    assert.equal(result.ok, false)
    assert.ok(result.errors.includes(`FAIL ${id} is not an accepted failure`), result.errors.join('\n'))
  }
})

test('an accepted failure that passes fails until the declaration drops it', () => {
  const result = evaluateReleaseGate(summaryOutput(), { declaredSkips: DECLARED_SKIPS, acceptedFailures: ['filter/crt'] })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => /^accepted failure filter\/crt was reported EXACT/.test(error)), result.errors.join('\n'))
})

test('near and deferred cases fail the gate', () => {
  const result = evaluateReleaseGate(summaryOutput({ counts: { near: 1, defer: 1 } }), POLICY)
  assert.equal(result.ok, false)
  assert.ok(result.errors.includes('PARITY-SUMMARY near=1, expected 0'))
  assert.ok(result.errors.includes('PARITY-SUMMARY defer=1, expected 0'))
})

test('an unreported authority case fails the gate (no partial or filtered runs)', () => {
  const result = evaluateReleaseGate(summaryOutput({ drop: ['filter/adjust'] }), POLICY)
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => /1 authority cases are not reported: filter\/adjust/.test(error)), result.errors.join('\n'))
})

test('a duplicate or unknown case id fails the gate', () => {
  const result = evaluateReleaseGate(summaryOutput({ extra: ['EXACT filter/adjust (again)', 'EXACT filter/bogus (x)'] }), POLICY)
  assert.equal(result.ok, false)
  assert.ok(result.errors.includes('filter/adjust is reported more than once'))
  assert.ok(result.errors.includes('filter/bogus is reported but is not an authority-manifest case'))
})

test('a missing or repeated PARITY-SUMMARY line fails the gate', () => {
  const withoutSummary = summaryOutput().replace(/^PARITY-SUMMARY .*$/m, '')
  assert.ok(evaluateReleaseGate(withoutSummary, POLICY).errors.includes('expected one PARITY-SUMMARY line, found 0'))
  const output = summaryOutput()
  const repeated = output + output.split('\n').filter((line) => line.startsWith('PARITY-SUMMARY')).join('\n')
  assert.ok(evaluateReleaseGate(repeated, POLICY).errors.includes('expected one PARITY-SUMMARY line, found 2'))
})

test('summary counts that disagree with the case lines fail the gate', () => {
  const result = evaluateReleaseGate(summaryOutput({ counts: { skip: 3, expected: 402 } }), POLICY)
  assert.equal(result.ok, false)
  assert.ok(result.errors.includes('PARITY-SUMMARY skip=3, expected 0'))
  assert.ok(result.errors.includes('PARITY-SUMMARY expected=402, expected 403'))
})

test('the CLI requires explicit declarations', () => {
  assert.throws(() => parseArgs(['log.txt', '--accepted-failures', 'filter/crt']), /--declared-skips is required/)
  assert.throws(() => parseArgs(['log.txt', '--declared-skips', '']), /--accepted-failures is required/)
  assert.deepEqual(parseArgs(['log.txt', '--declared-skips', '', '--accepted-failures', 'filter/crt']), {
    log: 'log.txt', declaredSkips: [], acceptedFailures: ['filter/crt'],
  })
  assert.throws(() => evaluateReleaseGate(summaryOutput(), { declaredSkips: DECLARED_SKIPS }), /explicit declaredSkips and acceptedFailures/)
  const unknown = evaluateReleaseGate(summaryOutput(), { declaredSkips: [...DECLARED_SKIPS, 'filter/bogus'], acceptedFailures: ACCEPTED_FAILURES })
  assert.ok(unknown.errors.includes('declared case filter/bogus is not an authority-manifest case'))
})

// The parity job's own shell steps from .github/workflows/export-kit.yml, run in
// order after `npm ci` with the summary command replaced by the given output.
function parityJobSteps(workflow = readFileSync('.github/workflows/export-kit.yml', 'utf8')) {
  const lines = workflow.split(/\r?\n/)
  const start = lines.indexOf('  parity:')
  assert.notEqual(start, -1, 'export-kit.yml has a parity job')
  let end = lines.findIndex((line, index) => index > start && /^ {2}\S/.test(line))
  if (end === -1) end = lines.length
  const steps = []
  for (let index = start; index < end; index += 1) {
    const match = /^(\s*)(?:- )?run: ?(.*)$/.exec(lines[index])
    if (!match) continue
    if (match[2].trim() !== '|') {
      steps.push(match[2].trim())
      continue
    }
    const indent = match[1].length + (lines[index].includes('- run:') ? 2 : 0)
    const body = []
    for (index += 1; index < end; index += 1) {
      const line = lines[index]
      if (line.trim() !== '' && line.search(/\S/) <= indent) { index -= 1; break }
      body.push(line.slice(indent + 2))
    }
    steps.push(body.join('\n'))
  }
  return steps.filter((step) => step !== 'npm ci')
}

function bashPath(path, platform = process.platform) {
  return platform === 'win32'
    ? path.replace(/^([A-Za-z]):[\\/]/, (_match, drive) => `/${drive.toLowerCase()}/`).replaceAll('\\', '/')
    : path
}

test('Windows temporary files use drive-mounted paths in the Bash gate fixture', () => {
  assert.equal(bashPath('D:\\a\\_temp\\summary-output.txt', 'win32'), '/d/a/_temp/summary-output.txt')
})

test('the export-kit parity job has the same executable steps with Windows line endings', () => {
  const workflow = readFileSync('.github/workflows/export-kit.yml', 'utf8')
  assert.deepEqual(parityJobSteps(workflow.replace(/\r?\n/g, '\r\n')), parityJobSteps(workflow))
})

function runParityJob(output) {
  const runnerTemp = mkdtempSync(join(tmpdir(), 'cpu-release-gate-'))
  const fakeSummary = join(runnerTemp, 'summary-output.txt')
  writeFileSync(fakeSummary, output)
  for (const step of parityJobSteps()) {
    assert.doesNotMatch(step, /\.\/scripts\/parity-summary(?!\s*(?:2>&1|\||$))/m, 'the job runs the summary over every case')
    const script = step.replaceAll('./scripts/parity-summary', 'cat "$FAKE_SUMMARY"')
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
      encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: bashPath(runnerTemp), FAKE_SUMMARY: bashPath(fakeSummary) },
    })
    if (result.status !== 0) return { status: result.status, output: result.stdout + result.stderr }
  }
  return { status: 0, output: '' }
}

test('the export-kit parity job passes the real-shaped summary', () => {
  const result = runParityJob(summaryOutput())
  assert.equal(result.status, 0, result.output)
})

test('the export-kit parity job refuses a release with a MISSING case', () => {
  const result = runParityJob(summaryOutput({ verdicts: { 'synth/roll': 'MISSING' } }))
  assert.notEqual(result.status, 0, 'a MISSING case must fail the release job')
})

test('the export-kit parity job refuses a release with an undeclared skip', () => {
  const result = runParityJob(summaryOutput({ verdicts: { 'filter/adjust': 'SKIP' } }))
  assert.notEqual(result.status, 0, 'an undeclared skip must fail the release job')
})

// --- Boundary and malformed-input regressions -----------------------------

// The gate contract pins tolerance at exactly 2. One below and one above must
// both fail, and so must a string that only looks like the number.
test('the tolerance boundary rejects 1 and 3 but accepts exactly 2', () => {
  assert.equal(evaluateReleaseGate(summaryOutput(), POLICY).ok, true)
  for (const tolerance of [1, 3]) {
    const result = evaluateReleaseGate(summaryOutput({ counts: { tolerance } }), POLICY)
    assert.equal(result.ok, false, `tolerance=${tolerance} must fail`)
    assert.ok(result.errors.includes(`PARITY-SUMMARY tolerance=${tolerance}, the contract is 2`), result.errors.join('\n'))
  }
  const stringly = evaluateReleaseGate(summaryOutput({ counts: { tolerance: '2' } }), POLICY)
  assert.equal(stringly.ok, false, 'a string tolerance is not the number 2')
  assert.ok(stringly.errors.some((error) => /^PARITY-SUMMARY tolerance=2, the contract is 2$/.test(error)), stringly.errors.join('\n'))
})

// A summary whose counts are off by one must fail on that count alone; every
// case line still grades, and the identity check is the only knock-on finding.
test('an off-by-one count fails even when every case line still grades', () => {
  const result = evaluateReleaseGate(summaryOutput({ counts: { exact: 402, executed: 402 } }), POLICY)
  assert.equal(result.ok, false)
  assert.ok(result.errors.includes('PARITY-SUMMARY executed=402, expected 403'), result.errors.join('\n'))
  assert.ok(result.errors.includes('PARITY-SUMMARY exact=402, expected 403'), result.errors.join('\n'))
  assert.ok(result.errors.includes('PARITY-SUMMARY expected does not equal executed + skip + missing'), result.errors.join('\n'))
  assert.equal(result.errors.length, 3, result.errors.join('\n'))
  assert.deepEqual(result.counts, { reported: 403, missing: 0, skip: 0, fail: 0 })
})

// The counts must be numbers, not numeric strings: a quoted "0" is a mismatch
// even though it prints the same in the error text.
test('string counts are rejected rather than coerced', () => {
  const result = evaluateReleaseGate(summaryOutput({ counts: { skip: '0' } }), POLICY)
  assert.equal(result.ok, false)
  assert.ok(result.errors.includes('PARITY-SUMMARY skip=0, expected 0'), result.errors.join('\n'))
})

// An object summary that omits required keys, or an array, fails every count it
// cannot satisfy rather than defaulting to zero.
test('a summary that is not a complete object fails the count cross-check', () => {
  const list = evaluateReleaseGate(summaryOutput().replace(/^PARITY-SUMMARY .*$/m, 'PARITY-SUMMARY []'), POLICY)
  assert.equal(list.ok, false)
  assert.ok(list.errors.includes('PARITY-SUMMARY expected=undefined, expected 403'), list.errors.join('\n'))
  assert.ok(list.errors.includes('PARITY-SUMMARY missing=undefined, expected 0'), list.errors.join('\n'))
  const partial = evaluateReleaseGate(summaryOutput({ strip: ['tolerance'] }), POLICY)
  assert.equal(partial.ok, false)
  assert.ok(partial.errors.includes('PARITY-SUMMARY tolerance=undefined, the contract is 2'), partial.errors.join('\n'))
  const noMissing = evaluateReleaseGate(summaryOutput({ strip: ['missing'] }), POLICY)
  assert.equal(noMissing.ok, false)
  assert.ok(noMissing.errors.includes('PARITY-SUMMARY missing=undefined, expected 0'), noMissing.errors.join('\n'))
})

test('malformed summary JSON reports the parse failure and nothing else', () => {
  const result = evaluateReleaseGate(summaryOutput().replace(/^PARITY-SUMMARY .*$/m, 'PARITY-SUMMARY {"expected":403,'), POLICY)
  assert.equal(result.ok, false)
  assert.equal(result.errors.length, 1, result.errors.join('\n'))
  assert.match(result.errors[0], /^PARITY-SUMMARY line is not JSON: /)
  // Counts cannot be cross-checked without a summary, so they still report.
  assert.deepEqual(result.counts, { reported: 403, missing: 0, skip: 0, fail: 0 })
})

// Only a bare `VERDICT id` line counts. Indented, lower-cased, and truncated
// variants must not be graded, so the case shows up unreported.
test('verdict lines must start the line and use the exact upper-case token', () => {
  for (const rewrite of [
    (line) => ` ${line}`,
    (line) => line.replace(/^EXACT/, 'exact'),
    (line) => line.replace(/^EXACT /, ''),
  ]) {
    const output = summaryOutput()
      .split('\n')
      .map((line) => (line.startsWith('EXACT filter/adjust ') ? rewrite(line) : line))
      .join('\n')
    const result = evaluateReleaseGate(output, POLICY)
    assert.equal(result.ok, false)
    assert.ok(result.errors.some((error) => /^1 authority cases are not reported: filter\/adjust$/.test(error)), result.errors.join('\n'))
  }
})

test('a DEFER case line fails the gate on its own', () => {
  const output = summaryOutput({ counts: { executed: 402, exact: 402 } })
    .replace(/^EXACT filter\/adjust .*$/m, 'DEFER filter/adjust (deferred)')
  const result = evaluateReleaseGate(output, POLICY)
  assert.equal(result.ok, false)
  assert.ok(result.errors.includes('DEFER filter/adjust: a release accepts no deferred cases'), result.errors.join('\n'))
})

test('a NEAR case with no reviewed evidence fails the gate', () => {
  const output = summaryOutput({ counts: { near: 1, exact: 402, executed: 403 } })
    .replace(/^EXACT filter\/adjust .*$/m, 'NEAR filter/adjust (close)')
  const result = evaluateReleaseGate(output, POLICY)
  assert.equal(result.ok, false)
  assert.ok(result.errors.includes('NEAR filter/adjust: missing or invalid reviewed case evidence'), result.errors.join('\n'))
})

// CRLF logs (Windows runners) and logs without a trailing newline must grade
// identically to the canonical LF output.
test('CRLF and unterminated logs produce the same verdict as LF', () => {
  const canonical = evaluateReleaseGate(summaryOutput(), POLICY)
  assert.equal(canonical.ok, true)
  assert.deepEqual(evaluateReleaseGate(summaryOutput().replace(/\n/g, '\r\n'), POLICY), canonical)
  assert.deepEqual(evaluateReleaseGate(summaryOutput().replace(/\n$/, ''), POLICY), canonical)
})

test('an empty log fails with the summary and every unreported case', () => {
  const result = evaluateReleaseGate('', POLICY)
  assert.equal(result.ok, false)
  assert.ok(result.errors.includes('expected one PARITY-SUMMARY line, found 0'))
  assert.ok(result.errors.includes(`${sourceEffectIds.length} authority cases are not reported: ${sourceEffectIds.join(', ')}`), result.errors.join('\n'))
})

test('declarations must be arrays, not strings or missing values', () => {
  for (const policy of [
    { declaredSkips: '', acceptedFailures: [] },
    { declaredSkips: [], acceptedFailures: undefined },
    {},
  ]) {
    assert.throws(() => evaluateReleaseGate(summaryOutput(), policy), /explicit declaredSkips and acceptedFailures arrays/)
  }
})

test('CLI option parsing rejects missing values, unknown flags, and extra operands', () => {
  assert.throws(() => parseArgs(['log.txt', '--accepted-failures', '']), /--declared-skips is required/)
  assert.throws(() => parseArgs(['log.txt', '--declared-skips', '']), /--accepted-failures is required/)
  assert.throws(() => parseArgs(['log.txt', '--declared-skips']), /--declared-skips needs a value/)
  assert.throws(() => parseArgs(['log.txt', '--declared-skips', '', '--accepted-failures', '', '--bogus']), /Unknown release-gate option --bogus/)
  assert.throws(() => parseArgs(['--declared-skips', '', '--accepted-failures', '']), /usage: release-gate\.js/)
  assert.throws(() => parseArgs(['a.txt', 'b.txt', '--declared-skips', '', '--accepted-failures', '']), /Unexpected argument b\.txt/)
  assert.deepEqual(parseArgs(['log.txt', '--declared-skips', 'a/b, c/d  e/f', '--accepted-failures', 'x/y']), {
    log: 'log.txt', declaredSkips: ['a/b', 'c/d', 'e/f'], acceptedFailures: ['x/y'],
  })
})

// The script is the thing the release job actually runs, so exercise its exit
// codes directly: 0 passing, 1 for gate findings, 2 for a usage or IO error.
function runGate(args) {
  const script = fileURLToPath(new URL('../scripts/parity/release-gate.js', import.meta.url))
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
}

test('the release-gate CLI exits 0 on a pass and 1 with findings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cpu-gate-cli-'))
  const passing = join(dir, 'passing.log')
  writeFileSync(passing, summaryOutput())
  const pass = runGate([passing, '--declared-skips', '', '--accepted-failures', ''])
  assert.equal(pass.status, 0, pass.stdout + pass.stderr)
  assert.match(pass.stdout, /release gate: PASS\n$/)

  const failing = join(dir, 'failing.log')
  writeFileSync(failing, summaryOutput({ verdicts: { 'filter/crt': 'FAIL' } }))
  const fail = runGate([failing, '--declared-skips', '', '--accepted-failures', ''])
  assert.equal(fail.status, 1, fail.stdout + fail.stderr)
  assert.match(fail.stdout, /^::error::FAIL filter\/crt is not an accepted failure$/m)
  assert.match(fail.stdout, /release gate: FAIL \(1 findings\)\n$/)
  assert.equal(fail.stdout.match(/^::error::/gm).length, 1)
})

test('the release-gate CLI exits 2 when the log or usage is unusable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cpu-gate-cli-'))
  const missing = runGate([join(dir, 'absent.log'), '--declared-skips', '', '--accepted-failures', ''])
  assert.equal(missing.status, 2, missing.stdout + missing.stderr)
  assert.match(missing.stderr, /ENOENT/)
  const usage = runGate([join(dir, 'absent.log'), '--declared-skips', ''])
  assert.equal(usage.status, 2, usage.stdout + usage.stderr)
  assert.match(usage.stderr, /--accepted-failures is required/)
})
