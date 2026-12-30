import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

// Values, warning text and draws recorded from noisemaker 2.x at
// 9a33fc9c3166a80b11c34afa7aa770c02480948e with the full effect catalog.
for (const [parameter, expression, original, expected, draw] of [
  ['scaleX', '0', 0, 1],
  ['scaleX', '-2', -2, 1],
  ['scaleX', '100000', 100000, 100],
  ['scaleX', '-rand(1, 5)', -1.0225846767425537, 1, ['scaleX/o0', 24250170]],
  ['scaleX', 'rand(-5, 0)', -3.910190463066101, 1, ['scaleX', 936139365]],
  ['scaleX', 'rand(1, 5) * 1000', 1022.5846767425537, 100, ['scaleX/o0', 24250170]],
  ['octaves', 'randInt(20, 30)', 29, 8, ['octaves', 1804517339]],
  ['scaleX', '1', 1, 1],
  ['scaleX', '100', 100, 100],
  ['scaleX', '50', 50, 50],
  ['scaleX', '2 - 5', -3, 1],
  ['octaves', '100.5', 101, 8],
]) {
  test(`${parameter}: ${expression} matches the authority's value, S002 warning and draws`, () => {
    const source = `search synth, filter, mixer\nseed 3\nnoise(${parameter}: ${expression}).write(o0)\nrender(o0)`
    const draws = []
    const compiled = compileDsl(source, registry, { onDraw: (entry) => draws.push(entry) })
    assert.equal(compiled.chains[0].steps[0].params[parameter], expected)
    assert.deepEqual(compiled.diagnostics, original === expected ? [] : [{
      code: 'S002',
      severity: 'warning',
      message: `Argument out of range for '${parameter}' in noise() (got ${original}, clamped to ${expected})`,
    }])
    assert.deepEqual(draws, [
      ...(draw ? [{ seed: 3, key: `synth.noise@noise_1/${draw[0]}`, u: draw[1] }] : []),
      { seed: 3, key: 'synth.noise@noise_1/seed/inherit', u: 221463811 },
    ])
  })
}

test('direct effect argument normalization retains its range validation', () => {
  const definition = registry.resolve('noise', ['synth'])
  assert.throws(() => definition.normalizeArguments([{ name: 'scaleX', value: 0 }]), /must be at least 1/)
  assert.throws(() => definition.normalizeArguments([{ name: 'scaleX', value: 100000 }]), /must be at most 100/)
})

test('range warnings follow parameter order rather than named argument order', () => {
  const compiled = compileDsl('search synth\nnoise(seed: 0, scaleY: 100000, scaleX: 0).write(o0)', registry)
  assert.deepEqual(compiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'scaleX' in noise() (got 0, clamped to 1)" },
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'scaleY' in noise() (got 100000, clamped to 100)" },
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'seed' in noise() (got 0, clamped to 1)" },
  ])
})

test('overridden arguments and later compilations produce no stale range warnings', () => {
  const clamped = compileDsl('search synth\nnoise(scaleX: 0).write(o0)', registry)
  assert.equal(clamped.diagnostics.length, 1)
  const replaced = compileDsl('search synth\nnoise(scaleX: 0, scaleX: 50).write(o0)', registry)
  assert.equal(replaced.chains[0].steps[0].params.scaleX, 50)
  assert.deepEqual(replaced.diagnostics, [])
})

test('inline-chain range warnings retain their parameter position', () => {
  const compiled = compileDsl('search synth, mixer\nsolid().blendMode(mix: 1000, blendTex: noise(scaleX: 0)).write(o0)', registry)
  assert.deepEqual(compiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'scaleX' in noise() (got 0, clamped to 1)" },
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'mix' in blendMode() (got 1000, clamped to 100)" },
  ])
})

function compileStep(body, stepIndex, parameter) {
  const compiled = compileDsl(`search synth, filter, mixer\nseed 3\n${body}\nrender(o0)`, registry)
  return {
    value: compiled.chains[0].steps[stepIndex].params[parameter],
    warnings: compiled.diagnostics.map((entry) => entry.message),
  }
}

test('float bounds are inclusive at both edges and clamp only beyond them', () => {
  // filter/tint.alpha is [0, 1]; the endpoints themselves are in range.
  for (const [expression, expected] of [['0', 0], ['1', 1], ['0.5', 0.5], ['0.9999999999', 0.9999999999]]) {
    const { value, warnings } = compileStep(`noise().tint(alpha: ${expression}).write(o0)`, 1, 'alpha')
    assert.equal(value, expected, expression)
    assert.deepEqual(warnings, [], expression)
  }
  for (const [expression, expected, got] of [
    ['0 - 0.0000001', 0, '-1e-7'],
    ['1 + 0.0000001', 1, '1.0000001'],
    ['1.0000000000000002', 1, '1.0000000000000002'],
  ]) {
    const { value, warnings } = compileStep(`noise().tint(alpha: ${expression}).write(o0)`, 1, 'alpha')
    assert.equal(value, expected, expression)
    assert.deepEqual(warnings, [
      `Argument out of range for 'alpha' in tint() (got ${got}, clamped to ${expected})`,
    ], expression)
  }
})

test('int clamping applies to the rounded value and reports the rounded value', () => {
  // synth/noise.octaves is [1, 8]; rounding precedes the range check.
  for (const [expression, expected, warning] of [
    ['7.5', 8, null],
    ['2.5', 3, null],
    ['3.0000001', 3, null],
    ['8.5', 8, "Argument out of range for 'octaves' in noise() (got 9, clamped to 8)"],
    ['-3.5', 1, "Argument out of range for 'octaves' in noise() (got -3, clamped to 1)"],
    ['-2.5', 1, "Argument out of range for 'octaves' in noise() (got -2, clamped to 1)"],
    ['0.4999999999', 1, "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)"],
    ['16777215', 8, "Argument out of range for 'octaves' in noise() (got 16777215, clamped to 8)"],
  ]) {
    const { value, warnings } = compileStep(`noise(octaves: ${expression}).write(o0)`, 0, 'octaves')
    assert.equal(value, expected, expression)
    assert.deepEqual(warnings, warning ? [warning] : [], expression)
  }
})

test('int bounds reach the edge without a warning and canonicalize a rounded negative zero', () => {
  // filter/blur.radiusX is [0, 50].
  for (const [expression, expected, warning] of [
    ['49.5', 50, null],
    ['50', 50, null],
    ['0.4', 0, null],
    ['-0.5', 0, null],
    ['50.5', 50, "Argument out of range for 'radiusX' in blur() (got 51, clamped to 50)"],
    ['-0.6', 0, "Argument out of range for 'radiusX' in blur() (got -1, clamped to 0)"],
  ]) {
    const { value, warnings } = compileStep(`noise().blur(radiusX: ${expression}).write(o0)`, 1, 'radiusX')
    assert.equal(value, expected, expression)
    assert.equal(Object.is(value, -0), false, expression)
    assert.deepEqual(warnings, warning ? [warning] : [], expression)
  }
})

test('positional arguments clamp through the same path as named ones', () => {
  const named = compileStep('noise(octaves: 99).write(o0)', 0, 'octaves')
  const positional = compileStep('noise(1, 99).write(o0)', 0, 'octaves')
  assert.deepEqual(positional, named)
  assert.deepEqual(positional, {
    value: 8,
    warnings: ["Argument out of range for 'octaves' in noise() (got 99, clamped to 8)"],
  })
})

test('let-substituted values clamp, and a negative zero canonicalizes only for int parameters', () => {
  const intZero = compileStep('let z = -0\nnoise().blur(radiusX: z).write(o0)', 1, 'radiusX')
  assert.equal(intZero.value, 0)
  assert.equal(Object.is(intZero.value, -0), false)
  assert.deepEqual(intZero.warnings, [])

  const floatZero = compileStep('let z = -0\nnoise().tint(alpha: z).write(o0)', 1, 'alpha')
  assert.equal(Object.is(floatZero.value, -0), true)
  assert.deepEqual(floatZero.warnings, [])

  assert.deepEqual(compileStep('let a = 5\nnoise().tint(alpha: a).write(o0)', 1, 'alpha'), {
    value: 1,
    warnings: ["Argument out of range for 'alpha' in tint() (got 5, clamped to 1)"],
  })
})

test('a repeated named parameter keeps the last value and warns only for that value', () => {
  assert.deepEqual(compileStep('noise(octaves: 99, octaves: 5).write(o0)', 0, 'octaves'), {
    value: 5,
    warnings: [],
  })
  assert.deepEqual(compileStep('noise(octaves: 5, octaves: 99).write(o0)', 0, 'octaves'), {
    value: 8,
    warnings: ["Argument out of range for 'octaves' in noise() (got 99, clamped to 8)"],
  })
})

test('a rounded value that leaves the discrete-int window is rejected, not clamped', () => {
  // 2^24 is the S016 limit: rounding happens first, so 16777215.6 rounds out of
  // the window and must throw instead of reaching the [1, 8] clamp path.
  for (const [expression, got] of [
    ['16777215.6', '16777215.6'],
    ['16777216', '16777216'],
    ['0 - 16777216', '-16777216'],
  ]) {
    const source = `search synth, filter, mixer\nseed 3\nnoise(octaves: ${expression}).write(o0)\nrender(o0)`
    assert.throws(
      () => compileDsl(source, registry),
      (error) => error?.code === 'S016'
        && error.message === `<dsl>:3:16: Integer parameter 'octaves' in noise() must round to an exact integer within |value| < 16777216 (got ${got})`
        && error.line === 3 && error.column === 16,
      expression,
    )
  }
})

test('non-finite floats take the default with a finite-number warning, never a clamp', () => {
  // synth/noise.scaleX defaults to 75; a non-finite input is not clamped to an edge.
  for (const [expression, got] of [['0 / 0', 'NaN'], ['1 / 0', 'Infinity'], ['0 - 1 / 0', '-Infinity']]) {
    assert.deepEqual(compileStep(`noise(scaleX: ${expression}).write(o0)`, 0, 'scaleX'), {
      value: 75,
      warnings: [`Argument out of range for 'scaleX' in noise() (got ${got}, requires a finite number)`],
    }, expression)
  }
  // int parameters fail closed on the same inputs instead of warning.
  for (const [expression, got] of [['0 / 0', 'NaN'], ['1 / 0', 'Infinity']]) {
    assert.throws(
      () => compileDsl(`search synth, filter, mixer\nseed 3\nnoise(octaves: ${expression}).write(o0)\nrender(o0)`, registry),
      (error) => error?.code === 'S016'
        && error.message === `<dsl>:3:16: Integer parameter 'octaves' in noise() requires a finite number (got ${got})`,
      expression,
    )
  }
})

test('boolean arguments enter the range path as 0 and 1', () => {
  // A bool coerced to a number is clamped like any other value: true is in
  // range, false warns with the coerced 0.
  assert.deepEqual(compileStep('noise(scaleX: true).write(o0)', 0, 'scaleX'), { value: 1, warnings: [] })
  assert.deepEqual(compileStep('noise(scaleY: false).write(o0)', 0, 'scaleY'), {
    value: 1,
    warnings: ["Argument out of range for 'scaleY' in noise() (got 0, clamped to 1)"],
  })
})

test('negative bounds clamp upward and stay watch-free at the edge', () => {
  // mixer/blendMode.mix is [-100, 100].
  const edge = compileStep('solid().blendMode(mix: -100, blendTex: noise()).write(o0)', 1, 'mix')
  assert.equal(edge.value, -100)
  assert.deepEqual(edge.warnings, [])
  const beyond = compileStep('solid().blendMode(mix: -100.0001, blendTex: noise()).write(o0)', 1, 'mix')
  assert.equal(beyond.value, -100)
  assert.deepEqual(beyond.warnings, [
    "Argument out of range for 'mix' in blendMode() (got -100.0001, clamped to -100)",
  ])
})
