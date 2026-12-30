import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { compareRgba8 } from '../scripts/parity/lib.js'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RUNNER = resolve(projectRoot, 'scripts/parity/run.js')

// Argument/filter/exit-status edge cases for the parity gate. Every case below runs the
// real entrypoint in a child process so the observed exit status is the process's own,
// not an inferred one. The single-case fixture is small and deterministic; the runner
// never exceeds a second per invocation here.
function run(args) {
  const result = spawnSync(process.execPath, [RUNNER, ...args], { cwd: projectRoot, encoding: 'utf8' })
  assert.equal(result.error, undefined)
  assert.equal(result.signal, null)
  return { code: result.status, stdout: result.stdout, stderr: result.stderr }
}

function parseJsonSummary(stdout) {
  return JSON.parse(stdout)
}

test('compareRgba8 reports byte-exact and tolerance parity metrics', () => {
  const result = compareRgba8(
    Uint8Array.of(0, 10, 20, 255, 40, 50, 60, 255),
    Uint8Array.of(0, 11, 18, 255, 44, 50, 60, 255),
    2,
  )
  assert.deepEqual(result, {
    exact: false,
    pass: false,
    maxError: 4,
    meanError: 0.875,
    differingChannels: 3,
    channelsOverTolerance: 1,
  })
})

test('compareRgba8 treats the tolerance as inclusive and one byte past it as a failure', () => {
  const atTolerance = compareRgba8(Uint8Array.of(0, 100, 255), Uint8Array.of(2, 98, 253), 2)
  assert.deepEqual(atTolerance, {
    exact: false,
    pass: true,
    maxError: 2,
    meanError: 2,
    differingChannels: 3,
    channelsOverTolerance: 0,
  })
  const pastTolerance = compareRgba8(Uint8Array.of(0, 100, 255), Uint8Array.of(2, 98, 252), 2)
  assert.equal(pastTolerance.pass, false)
  assert.equal(pastTolerance.maxError, 3)
  assert.equal(pastTolerance.channelsOverTolerance, 1)
})

test('compareRgba8 at zero tolerance fails on a single byte and accepts an identical pair', () => {
  const identical = compareRgba8(Uint8Array.of(7, 7, 7, 255), Uint8Array.of(7, 7, 7, 255), 0)
  assert.equal(identical.exact, true)
  assert.equal(identical.pass, true)
  const singleByte = compareRgba8(Uint8Array.of(7), Uint8Array.of(8), 0)
  assert.deepEqual(
    [singleByte.exact, singleByte.pass, singleByte.maxError, singleByte.channelsOverTolerance],
    [false, false, 1, 1],
  )
})

test('compareRgba8 rejects mismatched RGBA lengths before comparing bytes', () => {
  assert.throws(() => compareRgba8(Uint8Array.of(0, 1, 2, 3), Uint8Array.of(0, 1, 2)), {
    name: 'TypeError',
    message: 'Parity images must have matching RGBA lengths',
  })
  assert.throws(() => compareRgba8(new Uint8Array(0), Uint8Array.of(0)), TypeError)
})

test('compareRgba8 on an empty pair is exact with no error channels', () => {
  const empty = compareRgba8(new Uint8Array(0), new Uint8Array(0))
  assert.equal(empty.exact, true)
  assert.equal(empty.pass, true)
  assert.equal(empty.maxError, 0)
  assert.equal(empty.differingChannels, 0)
  assert.equal(empty.channelsOverTolerance, 0)
  // meanError divides by the channel count; the empty pair must not report a finite mean.
  assert.equal(Number.isFinite(empty.meanError), false)
})

test('runner rejects an unknown option with exit status 1 and no parity output', () => {
  const result = run(['--bogus', '--only', 'filter/adjust'])
  assert.equal(result.code, 1)
  assert.match(result.stderr, /TypeError: Unknown parity option --bogus/)
  assert.equal(result.stdout, '')
})

test('runner rejects the --option=value spelling rather than silently ignoring it', () => {
  const result = run(['--suite=defaults'])
  assert.equal(result.code, 1)
  assert.match(result.stderr, /Unknown parity option --suite=defaults/)
})

test('runner rejects a trailing or missing option value instead of defaulting', () => {
  for (const [args, pattern] of [
    [['--suite'], /--suite must be all, classic, or defaults/],
    [['--size'], /--size must be a positive integer/],
    [['--tolerance'], /--tolerance must be a non-negative integer/],
    [['--seed'], /--seed must be an integer/],
  ]) {
    const result = run(args)
    assert.equal(result.code, 1, `${args.join(' ')} must exit 1`)
    assert.match(result.stderr, pattern)
    assert.equal(result.stdout, '', `${args.join(' ')} must not print a parity line`)
  }
})

test('runner rejects out-of-range numeric arguments', () => {
  for (const [args, pattern] of [
    [['--size', '0'], /--size must be a positive integer/],
    [['--size', '1.5'], /--size must be a positive integer/],
    [['--seed', '1.5'], /--seed must be an integer/],
    [['--tolerance', '-1'], /--tolerance must be a non-negative integer/],
    [['--time', 'abc'], /--time must be finite/],
  ]) {
    const result = run([...args, '--only', 'filter/adjust'])
    assert.equal(result.code, 1, `${args.join(' ')} must exit 1`)
    assert.match(result.stderr, pattern)
  }
})

test('runner accepts a zero tolerance and reports it in the summary line', () => {
  const result = run(['--only', 'filter/adjust', '--tolerance', '0'])
  assert.equal(result.code, 0)
  assert.match(result.stdout, /^Parity 1\/1 within ±0 RGBA bytes; 1 byte-exact;/m)
})

test('runner filters by exact id and by the double-underscore spelling', () => {
  for (const selector of ['filter/adjust', 'filter__adjust']) {
    const result = run(['--only', selector, '--json'])
    assert.equal(result.code, 0, `--only ${selector} must exit 0`)
    const summary = parseJsonSummary(result.stdout)
    assert.equal(summary.effects, 1)
    assert.deepEqual(summary.results.map((entry) => entry.id), ['filter/adjust'])
  }
})

test('runner selects nothing for a partial or near-miss filter and still exits 0', () => {
  for (const selector of ['filter', 'filter__levels']) {
    const result = run(['--only', selector, '--json'])
    assert.equal(result.code, 0, `--only ${selector} must exit 0`)
    const summary = parseJsonSummary(result.stdout)
    assert.deepEqual([summary.effects, summary.passed, summary.failures.length], [0, 0, 0])
  }
})

test('runner takes the last --only when the filter is repeated', () => {
  const result = run(['--only', 'filter/adjust', '--only', 'filter__levels', '--json'])
  assert.equal(result.code, 0)
  assert.equal(parseJsonSummary(result.stdout).effects, 0)
})

test('runner exits 0 with an empty selection for a suite that excludes the filter', () => {
  const result = run(['--suite', 'classic', '--only', 'filter/adjust'])
  assert.equal(result.code, 0)
  assert.match(result.stdout, /^Parity 0\/0 within ±2 RGBA bytes;/m)
})

test('runner reports a golden size mismatch as an error instead of a verdict', () => {
  const result = run(['--size', '16', '--only', 'filter/adjust'])
  assert.equal(result.code, 1)
  assert.match(result.stderr, /filter\/adjust golden is 8x8; requested 16x16/)
  assert.equal(result.stdout, '')
})

test('runner exits 1 on a failing comparison and prints one FAIL line per failure', () => {
  const result = run(['--only', 'filter/adjust', '--time', '-1'])
  assert.equal(result.code, 1)
  assert.match(result.stdout, /^FAIL filter\/adjust max=\d+ mean=[\d.]+ channels>2=\d+$/m)
  assert.equal(result.stdout.match(/^FAIL /gm).length, 1)
})

test('runner JSON output stays parseable on a failing comparison and repeats exactly', () => {
  const first = run(['--only', 'filter/adjust', '--time', '-1', '--json'])
  const second = run(['--only', 'filter/adjust', '--time', '-1', '--json'])
  assert.equal(first.code, 1)
  assert.equal(second.code, 1)
  assert.equal(first.stdout, second.stdout)
  const summary = parseJsonSummary(first.stdout)
  assert.deepEqual([summary.effects, summary.passed, summary.failures.length], [1, 0, 1])
  assert.equal(summary.failures[0].pass, false)
})

test('runner exit status follows the tolerance: a widened gate clears the same failing bytes', () => {
  const failing = run(['--only', 'filter/adjust', '--time', '-1', '--json'])
  const observedMax = parseJsonSummary(failing.stdout).failures[0].maxError
  assert.ok(observedMax > 2)
  const widened = run(['--only', 'filter/adjust', '--time', '-1', '--tolerance', String(observedMax), '--json'])
  assert.equal(widened.code, 0)
  const summary = parseJsonSummary(widened.stdout)
  assert.deepEqual([summary.passed, summary.byteExact, summary.failures.length], [1, 0, 0])
})
