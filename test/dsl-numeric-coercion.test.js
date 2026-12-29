import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body) {
  const source = `search synth, filter, mixer\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

// All ten GAP-068 issue programs, plus out-of-range fractional ints and controls,
// verified against noisemaker 2.x at 9a33fc9c3166a80b11c34afa7aa770c02480948e.
for (const [label, body, stepIndex, parameter, expected, warning] of [
  ['octaves: false (boolean out of range)', 'noise(octaves: false).write(o0)', 0, 'octaves', 1, "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)"],
  ['octaves: true (boolean in range)', 'noise(octaves: true).write(o0)', 0, 'octaves', 1, null],
  ['scaleX: true (boolean float in range)', 'noise(scaleX: true).write(o0)', 0, 'scaleX', 1, null],
  ['tint alpha: false (boolean float in range)', 'noise().tint(alpha: false).write(o0)', 1, 'alpha', 0, null],
  ['scaleX: oscKind.sine (enum out of range)', 'noise(scaleX: oscKind.sine).write(o0)', 0, 'scaleX', 1, "Argument out of range for 'scaleX' in noise() (got 0, clamped to 1)"],
  ['octaves: oscKind.tri (enum in range)', 'noise(octaves: oscKind.tri).write(o0)', 0, 'octaves', 1, null],
  ['octaves: midiMode.polyPressure (enum out of range)', 'noise(octaves: midiMode.polyPressure).write(o0)', 0, 'octaves', 8, "Argument out of range for 'octaves' in noise() (got 10, clamped to 8)"],
  ['scaleX: synth.noise.colorMode.rgb (registered enum in range)', 'noise(scaleX: synth.noise.colorMode.rgb).write(o0)', 0, 'scaleX', 1, null],
  ['octaves: 3.5 (fractional int in range rounds)', 'noise(octaves: 3.5).write(o0)', 0, 'octaves', 4, null],
  ['seed: 2.5 (fractional int in range rounds)', 'noise(seed: 2.5).write(o0)', 0, 'seed', 3, null],
  ['octaves: 0.5 (fractional int rounds into range)', 'noise(octaves: 0.5).write(o0)', 0, 'octaves', 1, null],
  ['octaves: 10.5 (fractional int above max rounds before clamp)', 'noise(octaves: 10.5).write(o0)', 0, 'octaves', 8, "Argument out of range for 'octaves' in noise() (got 11, clamped to 8)"],
  ['octaves: -1.5 (negative fractional int below min rounds before clamp)', 'noise(octaves: -1.5).write(o0)', 0, 'octaves', 1, "Argument out of range for 'octaves' in noise() (got -1, clamped to 1)"],
  ['control octaves: 3', 'noise(octaves: 3).write(o0)', 0, 'octaves', 3, null],
  ['control scaleX: 1.5', 'noise(scaleX: 1.5).write(o0)', 0, 'scaleX', 1.5, null],
  ['control wrap: true', 'noise(wrap: true).write(o0)', 0, 'wrap', true, null],
]) {
  test(`GAP-068: ${label} matches the authority value and S002 diagnostic`, () => {
    const compiled = compileProgram(body)
    assert.equal(compiled.chains[0].steps[stepIndex].params[parameter], expected)
    assert.deepEqual(compiled.diagnostics, warning ? [{
      code: 'S002',
      severity: 'warning',
      message: warning,
    }] : [])
  })
}

test('GAP-068: booleans, member paths, and fractional ints work through bindings, pick, unary +, and standard enums', () => {
  for (const [body, parameter, expected, warning] of [
    ['let b = false\nnoise(octaves: b).write(o0)', 'octaves', 1, "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)"],
    ['let k = oscKind.sine\nnoise(scaleX: k).write(o0)', 'scaleX', 1, "Argument out of range for 'scaleX' in noise() (got 0, clamped to 1)"],
    ['let n = synth.noise\nnoise(scaleX: n.colorMode.rgb).write(o0)', 'scaleX', 1, null],
    ['let a = oscKind.sine\nlet b = pick(a, oscKind.tri)\nnoise(scaleX: b).write(o0)', 'scaleX', 1, "Argument out of range for 'scaleX' in noise() (got 0, clamped to 1)"],
    ['noise(octaves: pick(false, true)).write(o0)', 'octaves', 1, null],
    ['noise(scaleX: pick(oscKind.sine, oscKind.tri)).write(o0)', 'scaleX', 1, null],
    ['noise(octaves: +true).write(o0)', 'octaves', 1, null],
    ['noise(octaves: +oscKind.tri).write(o0)', 'octaves', 1, null],
    ['noise(scaleX: palette.afterimage).write(o0)', 'scaleX', 3, null],
    ['noise(scaleX: audioBand.raw).write(o0)', 'scaleX', 4, null],
    ['noise(scaleX: channel.a).write(o0)', 'scaleX', 3, null],
    ['noise(scaleX: color.hsv).write(o0)', 'scaleX', 2, null],
    ['noise(scaleX: oscType.square).write(o0)', 'scaleX', 4, null],
    ['noise(10, oscKind.sine).write(o0)', 'octaves', 1, "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)"],
    ['noise(octaves: false, octaves: 3).write(o0)', 'octaves', 3, null],
  ]) {
    const compiled = compileProgram(body)
    assert.equal(compiled.chains[0].steps[0].params[parameter], expected, body)
    assert.deepEqual(compiled.diagnostics, warning ? [{
      code: 'S002',
      severity: 'warning',
      message: warning,
    }] : [], body)
  }

  const ordered = compileProgram('noise(seed: false, octaves: midiMode.polyPressure, scaleX: oscKind.sine).write(o0)')
  assert.deepEqual(ordered.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'octaves' in noise() (got 10, clamped to 8)" },
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'scaleX' in noise() (got 0, clamped to 1)" },
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'seed' in noise() (got 0, clamped to 1)" },
  ])
})

test('GAP-068: quoted strings and unresolvable member paths remain refused for numeric parameters', () => {
  for (const body of [
    'noise(scaleX: "oscKind.sine").write(o0)',
    'noise(scaleX: "true").write(o0)',
    'noise(octaves: "3").write(o0)',
    'let s = "oscKind.sine"\nnoise(scaleX: s).write(o0)',
    'let s = "oscKind.sine"\nlet p = pick(s, "oscKind.tri")\nnoise(scaleX: p).write(o0)',
    'noise(scaleX: oscKind.nope).write(o0)',
    'noise(scaleX: foo.bar).write(o0)',
    'noise(scaleX: filter.palette.index.afterimage).write(o0)',
    'let m = midiMode\nnoise(octaves: m.polyPressure).write(o0)',
  ]) {
    assert.throws(() => compileProgram(body), body)
  }
})

test('GAP-068: direct EffectDefinition.normalizeArguments validation remains unchanged', () => {
  const definition = registry.resolve('noise', ['synth'])
  assert.throws(() => definition.normalizeArguments([{ name: 'octaves', value: false }]), /must be an integer/)
  assert.throws(() => definition.normalizeArguments([{ name: 'octaves', value: 3.5 }]), /must be an integer/)
  assert.throws(() => definition.normalizeArguments([{ name: 'scaleX', value: true }]), /must be a finite number/)
  assert.throws(() => definition.normalizeArguments([{ name: 'scaleX', value: 'oscKind.sine' }]), /must be a finite number/)
  assert.throws(() => definition.normalizeArguments([{ name: 'scaleX', value: 0 }]), /must be at least 1/)
})

test('int parameters reject NaN and Infinity fail-closed with S016', () => {
  for (const expression of ['0 / 0', '1 / 0', '-1 / 0', '5 % 0']) {
    assert.throws(
      () => compileProgram(`noise(octaves: ${expression}).write(o0)`),
      (err) => err?.code === 'S016' && /requires a finite number/.test(err.message),
      expression,
    )
  }
  // A let-bound non-finite value is unset before admission and reports `null`.
  for (const expression of ['0 / 0', '1 / 0']) {
    assert.throws(
      () => compileProgram(`let n = ${expression}\nnoise(octaves: n).write(o0)`),
      (err) => err?.code === 'S016' && /\(got null\)/.test(err.message),
      expression,
    )
  }
  // The same non-finite inputs on a float parameter warn and fall back to the default.
  for (const [expression, got] of [['0 / 0', 'NaN'], ['1 / 0', 'Infinity'], ['-1 / 0', '-Infinity']]) {
    const compiled = compileProgram(`noise(scaleX: ${expression}).write(o0)`)
    assert.equal(compiled.chains[0].steps[0].params.scaleX, 75, expression)
    assert.deepEqual(compiled.diagnostics, [{
      code: 'S002',
      severity: 'warning',
      message: `Argument out of range for 'scaleX' in noise() (got ${got}, requires a finite number)`,
    }], expression)
  }
})

test('int parameters reject 2^24 and admit 2^24 - 1 before clamping', () => {
  for (const expression of ['16777216', '-16777216', '2 * 8388608', '16777215.5']) {
    assert.throws(
      () => compileProgram(`noise(octaves: ${expression}).write(o0)`),
      (err) => err?.code === 'S016' && /must round to an exact integer within/.test(err.message),
      expression,
    )
  }
  const below = compileProgram('noise(octaves: 16777215).write(o0)')
  assert.equal(below.chains[0].steps[0].params.octaves, 8)
  assert.deepEqual(below.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'octaves' in noise() (got 16777215, clamped to 8)",
  }])
})

test('negative zero is canonicalized for int parameters and preserved for float parameters', () => {
  for (const body of ['noise(octaves: -0).write(o0)', 'let n = -0\nnoise(octaves: n).write(o0)']) {
    const compiled = compileProgram(body)
    const value = compiled.chains[0].steps[0].params.octaves
    assert.equal(Object.is(value, -0), false, body)
    assert.equal(value, 1, body)
    assert.deepEqual(compiled.diagnostics, [{
      code: 'S002',
      severity: 'warning',
      message: "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)",
    }], body)
  }
  // filter/blur.radiusX is [0, 50]: a rounded -0 lands on the in-range edge as +0.
  const blur = compileProgram('noise().blur(radiusX: -0.5).write(o0)')
  assert.equal(Object.is(blur.chains[0].steps[1].params.radiusX, -0), false)
  assert.equal(blur.chains[0].steps[1].params.radiusX, 0)
  assert.deepEqual(blur.diagnostics, [])
  // Float parameters keep the sign of a negative zero carried through a binding.
  for (const [body, got] of [
    ['noise().tint(alpha: -0).write(o0)', '-0'],
    ['let a = -0\nnoise().tint(alpha: a).write(o0)', '-0'],
    ['let a = 0 * -1\nnoise().tint(alpha: a).write(o0)', '-0'],
  ]) {
    const compiled = compileProgram(body)
    const value = compiled.chains[0].steps[1].params.alpha
    assert.equal(Object.is(value, -0), true, `${body} (${got})`)
    assert.deepEqual(compiled.diagnostics, [], body)
  }
})
