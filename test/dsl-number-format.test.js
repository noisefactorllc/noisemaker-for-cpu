import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { formatDslNumber } from '../src/dsl/number-format.js'

const registry = createDefaultRegistry()

const cli = resolve('bin/noisemaker-cpu.js')

test('DSL number formatting keeps the value the parser folds back', () => {
  assert.equal(formatDslNumber(12), '12')
  assert.equal(formatDslNumber(-3.5), '-3.5')
  assert.equal(formatDslNumber(0), '0')
  assert.equal(formatDslNumber(0.1 + 0.2), '0.30000000000000004')
})

test('DSL number formatting keeps a negative zero sign', () => {
  assert.equal(formatDslNumber(-0), '-0')
})

test('DSL number formatting expands exponent notation into plain decimals', () => {
  assert.equal(formatDslNumber(1e-7), '0.0000001')
  assert.equal(formatDslNumber(-1e-7), '-0.0000001')
  assert.equal(formatDslNumber(1e21), '1000000000000000000000')
  assert.equal(formatDslNumber(1.5e-8), '0.000000015')
})

test('formatted numbers reparse to the same value through the DSL compiler', () => {
  // Includes both exponent extremes (5e-324 and MAX_VALUE format to 300+ digit
  // decimals with no exponent form) because the 2.x grammar has no exponent.
  const values = [1e-7, -0, 1.5e-8, 0.1 + 0.2, 5e-324, Number.MAX_VALUE, -Number.MAX_VALUE, 1e21, -1e21, 1.5e21]
  for (const value of values) {
    const source = `search synth\nsolid(color: vec3(${formatDslNumber(value)}, 0.5, 0.5)).write(o0)\nrender(o0)`
    const compiled = compileDsl(source, registry)
    const step = compiled.chains.flatMap((chain) => chain.steps).find((item) => item.definition?.id === 'synth/solid')
    const actual = step.params.color[0]
    assert.ok(Object.is(actual, value), `${formatDslNumber(value)} reparsed to ${actual}`)
    assert.deepEqual(compiled.diagnostics, [])
  }
})

test('DSL number formatting never emits exponent notation for any finite value', () => {
  const values = [5e-324, Number.MIN_VALUE, 1e-7, 1.5e-8, -1.5e-8, 1e21, 1.5e21, Number.MAX_VALUE, -Number.MAX_VALUE]
  for (const value of values) {
    const text = formatDslNumber(value)
    assert.doesNotMatch(text, /[eE]/, `${text} for ${value}`)
    assert.ok(Object.is(Number(text), value), `${text} does not round-trip ${value}`)
  }
})

test('DSL number formatting writes non-finite values as divisions', () => {
  assert.equal(formatDslNumber(NaN), '0 / 0')
  assert.equal(formatDslNumber(Infinity), '1 / 0')
  assert.equal(formatDslNumber(-Infinity), '-1 / 0')
})

test('CLI effect programs write small parameters without exponent notation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-number-'))
  try {
    const output = join(dir, 'small.png')
    const result = spawnSync(process.execPath, [
      cli, 'effect', 'noise', '--width=4', '--height=4',
      '--param', 'scaleX=0.0000001', '--param', 'scaleY=4', '--output', output,
    ], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    const negativeZero = spawnSync(process.execPath, [
      cli, 'effect', 'noise', '--width=4', '--height=4',
      '--param', 'scaleX=-0', '--param', 'scaleY=4', '--output', output,
    ], { encoding: 'utf8' })
    assert.equal(negativeZero.status, 0, negativeZero.stderr)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
