import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body) {
  const source = `search synth, filter\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function assertAuthorityS001(body, parameter) {
  assert.throws(
    () => compileProgram(body),
    (error) => {
      assert.equal(error.code, 'S001', `${body}: expected S001, got ${error.code ?? 'none'} (${error.message})`)
      assert.equal(
        error.message,
        `${error.sourceName}:${error.line}:${error.column}: String literal not allowed for boolean parameter '${parameter}'`,
        body,
      )
      return true
    },
    body,
  )
}

// GAP-073 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, parameter, expected] of [
  ['wrap: 1', 'noise(wrap: 1).write(o0)', 'wrap', true],
  ['wrap: 0', 'noise(wrap: 0).write(o0)', 'wrap', false],
  ['wrap: 2.5', 'noise(wrap: 2.5).write(o0)', 'wrap', true],
  ['wrap: -1', 'noise(wrap: -1).write(o0)', 'wrap', true],
  ['wrap: +0', 'noise(wrap: +0).write(o0)', 'wrap', false],
  ['ridges: 1', 'noise(ridges: 1).write(o0)', 'ridges', true],
  ['ridges: 0', 'noise(ridges: 0).write(o0)', 'ridges', false],
  ['let-bound 0 on wrap', 'let b = 0\nnoise(wrap: b).write(o0)', 'wrap', false],
  ['let-bound 1 on ridges', 'let b = 1\nnoise(ridges: b).write(o0)', 'ridges', true],
  ['part use override 0 on wrap', 'part p {\n  let k = true\n  noise(wrap: k)\n}\nuse(p, k: 0).write(o0)', 'wrap', false],
  ['pick(1, 0) on wrap', 'noise(wrap: pick(1, 0)).write(o0)', 'wrap', false],
  ['rand(0, 1) on wrap', 'noise(wrap: rand(0, 1)).write(o0)', 'wrap', true],
]) {
  test(`GAP-073 boolean numeric coercion (${label}) accepts with no diagnostics`, () => {
    const compiled = compileProgram(body)
    assert.equal(compiled.chains[0].steps[0].params[parameter], expected)
    assert.deepEqual(compiled.diagnostics, [])
  })
}

for (const [label, body, parameter] of [
  ['direct "true" on wrap', 'noise(wrap: "true").write(o0)', 'wrap'],
  ['direct "false" on wrap', 'noise(wrap: "false").write(o0)', 'wrap'],
  ['unary plus "true" on wrap', 'noise(wrap: +"true").write(o0)', 'wrap'],
  ['let-bound "true" on wrap', 'let b = "true"\nnoise(wrap: b).write(o0)', 'wrap'],
  ['part use override "true" on wrap', 'part p {\n  let k = true\n  noise(wrap: k)\n}\nuse(p, k: "true").write(o0)', 'wrap'],
  ['pick selects "true" on wrap', 'noise(wrap: pick(true, "true")).write(o0)', 'wrap'],
]) {
  test(`GAP-073 boolean string literal (${label}) reports S001`, () => {
    assertAuthorityS001(body, parameter)
  })
}

for (const [label, body, parameter, expectedDefault] of [
  ['direct foo.bar on wrap (default true)', 'noise(wrap: foo.bar).write(o0)', 'wrap', true],
  ['direct oscKind.tri on wrap (default true)', 'noise(wrap: oscKind.tri).write(o0)', 'wrap', true],
  ['direct oscKind.sine on wrap (default true)', 'noise(wrap: oscKind.sine).write(o0)', 'wrap', true],
  ['direct foo.bar on ridges (default false)', 'noise(ridges: foo.bar).write(o0)', 'ridges', false],
  ['let-bound foo.bar on wrap', 'let b = foo.bar\nnoise(wrap: b).write(o0)', 'wrap', true],
  ['part use override foo.bar on wrap', 'part p {\n  let k = true\n  noise(wrap: k)\n}\nuse(p, k: foo.bar).write(o0)', 'wrap', true],
  ['pick selects foo.bar on wrap', 'noise(wrap: pick(0, foo.bar)).write(o0)', 'wrap', true],
]) {
  test(`GAP-073 boolean dotted path (${label}) falls back to default with S002 warning`, () => {
    const compiled = compileProgram(body)
    assert.equal(compiled.chains[0].steps[0].params[parameter], expectedDefault)
    assert.deepEqual(compiled.diagnostics, [
      {
        code: 'S002',
        severity: 'warning',
        message: `Argument out of range for '${parameter}' in noise()`,
      },
    ])
  })
}

// GAP-073 edge values: a boolean parameter coerces any number by truthiness, so
// a non-finite quotient and a signed zero follow the numeric matrix above
// (0 / 0 and 1 / 0 are true, -0 is false) with no diagnostic, directly and
// through a let.
for (const [label, body, expected] of [
  ['wrap: 0 / 0', 'noise(wrap: 0 / 0).write(o0)', true],
  ['wrap: 1 / 0', 'noise(wrap: 1 / 0).write(o0)', true],
  ['wrap: -0', 'noise(wrap: -0).write(o0)', false],
  ['let-bound 0 / 0 on wrap', 'let b = 0 / 0\nnoise(wrap: b).write(o0)', true],
  ['let-bound -0 on wrap', 'let b = -0\nnoise(wrap: b).write(o0)', false],
]) {
  test(`GAP-073 boolean non-finite and -0 coercion (${label}) accepts with no diagnostics`, () => {
    const compiled = compileProgram(body)
    assert.equal(compiled.chains[0].steps[0].params.wrap, expected)
    assert.deepEqual(compiled.diagnostics, [])
  })
}

test('GAP-073 a surface read on a false-default boolean parameter falls back to false with S002', () => {
  const compiled = compileProgram('noise(ridges: read(o0)).write(o0)')
  assert.equal(compiled.chains[0].steps[0].params.ridges, false)
  assert.deepEqual(compiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'ridges' in noise()" },
  ])
})

test('GAP-073 controls: booleans, chance(), unselected pick branches, and S003 unknown identifiers remain unchanged', () => {
  assert.equal(compileProgram('noise(wrap: true).write(o0)').chains[0].steps[0].params.wrap, true)
  assert.equal(compileProgram('noise(wrap: false).write(o0)').chains[0].steps[0].params.wrap, false)
  assert.equal(compileProgram('noise(wrap: chance(0.5)).write(o0)').chains[0].steps[0].params.wrap, true)
  assert.equal(compileProgram('noise(wrap: pick("true", true)).write(o0)').chains[0].steps[0].params.wrap, true)
  assert.throws(
    () => compileProgram('noise(wrap: zzz).write(o0)'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )
})

// GAP-073 additional boundaries: a signed zero and a negative quotient both
// coerce by truthiness with no diagnostic, on either default.
for (const [label, body, parameter, expected] of [
  ['wrap: -0.0', 'noise(wrap: -0.0).write(o0)', 'wrap', false],
  ['wrap: -1 / 0', 'noise(wrap: -1 / 0).write(o0)', 'wrap', true],
  ['ridges: -0', 'noise(ridges: -0).write(o0)', 'ridges', false],
]) {
  test(`GAP-073 boolean signed-zero coercion (${label}) accepts with no diagnostics`, () => {
    const compiled = compileProgram(body)
    assert.equal(compiled.chains[0].steps[0].params[parameter], expected)
    assert.deepEqual(compiled.diagnostics, [])
  })
}

test('GAP-073 both boolean arguments accept a signed zero without diagnostics', () => {
  const compiled = compileProgram('noise(wrap: -0.0, ridges: -0.0).write(o0)')
  const { params } = compiled.chains[0].steps[0]
  assert.equal(params.wrap, false)
  assert.equal(params.ridges, false)
  assert.deepEqual(compiled.diagnostics, [])
})

test('GAP-073 a surface read on the true-default boolean parameter falls back to true with S002', () => {
  const compiled = compileProgram('noise(wrap: read(o0)).write(o0)')
  assert.equal(compiled.chains[0].steps[0].params.wrap, true)
  assert.deepEqual(compiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'wrap' in noise()" },
  ])
})

test('GAP-073 a dotted path in an unselected pick branch still falls back on a false-default boolean', () => {
  const compiled = compileProgram('noise(ridges: pick(foo.bar, 0)).write(o0)')
  assert.equal(compiled.chains[0].steps[0].params.ridges, false)
  assert.deepEqual(compiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'ridges' in noise()" },
  ])
})

test('GAP-073 two dotted boolean arguments report one S002 each, in argument order', () => {
  const compiled = compileProgram('noise(wrap: foo.bar, ridges: baz.qux).write(o0)')
  const { params } = compiled.chains[0].steps[0]
  assert.equal(params.wrap, true)
  assert.equal(params.ridges, false)
  assert.deepEqual(compiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'wrap' in noise()" },
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'ridges' in noise()" },
  ])
})

// GAP-073 boundary: a boolean coerces on a numeric parameter too (true -> 1),
// and a repeated boolean argument keeps the last value with no diagnostic.
test('GAP-073 a boolean coerces on a numeric parameter and a repeated argument keeps the last value', () => {
  const coerced = compileProgram('noise(scaleX: true).write(o0)')
  assert.equal(coerced.chains[0].steps[0].params.scaleX, 1)
  assert.deepEqual(coerced.diagnostics, [])

  const repeated = compileProgram('noise(wrap: 1, wrap: 0).write(o0)')
  assert.equal(repeated.chains[0].steps[0].params.wrap, false)
  assert.deepEqual(repeated.diagnostics, [])
})

// GAP-073 boundary: an array literal on a boolean parameter is handled before
// the parameter-type checks (upstream validator.js ArrayLiteral early branch),
// so each non-number element reports its own S002 and is replaced by 0.
test('GAP-073 an array literal on a boolean parameter reports one S002 per element', () => {
  const compiled = compileProgram('noise(wrap: [1, foo.bar]).write(o0)')
  assert.deepEqual(compiled.chains[0].steps[0].params.wrap, [1, 0])
  assert.deepEqual(compiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'wrap' in noise()" },
  ])
})

test('GAP-073 an empty array literal on a boolean parameter is accepted unchanged', () => {
  const compiled = compileProgram('noise(wrap: []).write(o0)')
  assert.deepEqual(compiled.chains[0].steps[0].params.wrap, [])
  assert.deepEqual(compiled.diagnostics, [])
})

// GAP-073 boundary: an automation value is out of range for a boolean, so it
// falls back to the parameter default (true for wrap, false for ridges).
test('GAP-073 an osc() automation on a boolean parameter falls back to its default', () => {
  const compiled = compileProgram('noise(wrap: osc(), ridges: osc()).write(o0)')
  const { params } = compiled.chains[0].steps[0]
  assert.equal(params.wrap, true)
  assert.equal(params.ridges, false)
  assert.deepEqual(compiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'wrap' in noise()" },
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'ridges' in noise()" },
  ])
})
