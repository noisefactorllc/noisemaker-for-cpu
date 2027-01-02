import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'

const registry = createDefaultRegistry()

function compileProgram(body, reg = registry, search = 'synth, filter') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, reg)
}

function assertAuthorityError(body, code, message) {
  assert.throws(
    () => compileProgram(body),
    (error) => {
      assert.equal(error.code, code, `${body}: expected ${code}, got ${error.code ?? 'none'} (${error.message})`)
      assert.equal(error.message, `${error.sourceName}:${error.line}:${error.column}: ${message}`, body)
      return true
    },
    body,
  )
}

// GAP-070 fail-first regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, parameter] of [
  [
    'direct choice-bearing string override',
    'part p {\n  let k = 1\n  noise(colorMode: k)\n}\nuse(p, k: "rgb").write(o0)',
    'colorMode',
  ],
  [
    'direct float string override',
    'part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: "3").write(o0)',
    'scaleX',
  ],
  [
    'outer let string override',
    'let x = "rgb"\npart p {\n  let k = 1\n  noise(colorMode: k)\n}\nuse(p, k: x).write(o0)',
    'colorMode',
  ],
  [
    'shadowed same-name string override',
    'let k = "rgb"\npart p {\n  let k = 1\n  noise(colorMode: k)\n}\nuse(p, k: k).write(o0)',
    'colorMode',
  ],
  [
    'pick selects quoted choice string over bare choice',
    'part p {\n  let k = 1\n  noise(colorMode: k)\n}\nuse(p, k: pick(rgb, "rgb")).write(o0)',
    'colorMode',
  ],
  [
    'pick selects quoted numeric string over number',
    'part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: pick(4, "3")).write(o0)',
    'scaleX',
  ],
  [
    'unary plus string override',
    'part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: +"3").write(o0)',
    'scaleX',
  ],
  [
    'nested part use string override',
    'part inner {\n  let k = 1\n  noise(colorMode: k)\n}\npart outer {\n  let k = 1\n  use(inner, k: k)\n}\nuse(outer, k: "rgb").write(o0)',
    'colorMode',
  ],
  [
    'positional numeric parameter string override',
    'part p {\n  let k = 1\n  noise(k)\n}\nuse(p, k: "3").write(o0)',
    'type',
  ],
]) {
  test(`GAP-070 part override string literal (${label}) reports S001`, () => {
    assertAuthorityError(
      body,
      'S001',
      `String literal not allowed for numeric parameter '${parameter}' - strings are only valid for type: "string" parameters`,
    )
  })
}

for (const [label, body, parameter, path] of [
  [
    'direct float unresolved enum override',
    'part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: foo.bar).write(o0)',
    'scaleX',
    'foo.bar',
  ],
  [
    'known enum missing member override',
    'part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: oscKind.missing).write(o0)',
    'scaleX',
    'oscKind.missing',
  ],
  [
    'outer let unresolved enum override',
    'let x = foo.bar\npart p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: x).write(o0)',
    'scaleX',
    'foo.bar',
  ],
  [
    'shadowed same-name unresolved enum override',
    'let k = foo.bar\npart p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: k).write(o0)',
    'scaleX',
    'foo.bar',
  ],
  [
    'pick selects unresolved enum over number',
    'part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: pick(4, foo.bar)).write(o0)',
    'scaleX',
    'foo.bar',
  ],
  [
    'unary plus unresolved enum override',
    'part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: +foo.bar).write(o0)',
    'scaleX',
    'foo.bar',
  ],
  [
    'nested part use unresolved enum override',
    'part inner {\n  let k = 1\n  noise(scaleX: k)\n}\npart outer {\n  let k = 1\n  use(inner, k: k)\n}\nuse(outer, k: foo.bar).write(o0)',
    'scaleX',
    'foo.bar',
  ],
  [
    'positional numeric parameter unresolved enum override',
    'part p {\n  let k = 1\n  noise(k)\n}\nuse(p, k: foo.bar).write(o0)',
    'type',
    'foo.bar',
  ],
]) {
  test(`GAP-070 part override unresolved enum path (${label}) reports S001`, () => {
    assertAuthorityError(body, 'S001', `Cannot resolve enum value for '${parameter}': '${path}'`)
  })
}

test('GAP-070 part override valid enum paths resolve for numeric parameters', () => {
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: oscKind.tri).write(o0)').chains[0].steps[0].params.scaleX,
    1,
  )
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  noise(colorMode: k)\n}\nuse(p, k: color.rgb).write(o0)').chains[0].steps[0].params.colorMode,
    1,
  )
  assert.equal(
    compileProgram('part inner {\n  let k = 1\n  noise(scaleX: k)\n}\npart outer {\n  let k = 1\n  use(inner, k: k)\n}\nuse(outer, k: oscKind.tri).write(o0)').chains[0].steps[0].params.scaleX,
    1,
  )
})

test('GAP-070 part override controls: bare choices and pick non-string branches remain valid', () => {
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  noise(colorMode: k)\n}\nuse(p, k: rgb).write(o0)').chains[0].steps[0].params.colorMode,
    1,
  )
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  noise(colorMode: k)\n}\nuse(p, k: pick("rgb", rgb)).write(o0)').chains[0].steps[0].params.colorMode,
    1,
  )
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: pick("3", 4)).write(o0)').chains[0].steps[0].params.scaleX,
    4,
  )
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: pick(foo.bar, 4)).write(o0)').chains[0].steps[0].params.scaleX,
    4,
  )
})

// A value reachable only through a second let carries no authored string, so
// `pick` cannot even be asked: every branch of the guard has to agree with the
// direct call, and the guard must fire exactly where the direct call does.
test('GAP-070 two-hop let and pick-that-cannot-hit keep the direct-call verdict', () => {
  for (const value of ['"3"', '"rgb"']) {
    // `let y = x` is still a string; the diagnostic names the parameter, and the
    // message is the authority's, unchanged by the extra hop.
    assertAuthorityError(
      `let x = ${value}\nlet y = x\npart p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: y).write(o0)`,
      'S001',
      "String literal not allowed for numeric parameter 'scaleX' - strings are only valid for type: \"string\" parameters",
    )
  }
  // A pick whose later branch is a value-held string is not rejected: the draw
  // may take the numeric branch, exactly as the direct call allows.
  assert.equal(
    compileProgram('let x = "3"\npart p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: pick(x, 4)).write(o0)').chains[0].steps[0].params.scaleX,
    4,
  )
  // Nested picks reach the quoted branch through the inner call.
  assertAuthorityError(
    'part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: pick(4, pick("3", 4))).write(o0)',
    'S001',
    "String literal not allowed for numeric parameter 'scaleX' - strings are only valid for type: \"string\" parameters",
  )
})

test('GAP-070 override path reports the same S016 as the direct call', () => {
  // A non-finite value typed at the call site is rejected with the authored
  // value, whether it is written inline or handed to a part's let.
  for (const value of ['0/0', '1/0']) {
    assert.throws(
      () => compileProgram(`noise(octaves: ${value}).write(o0)`),
      (error) => error.code === 'S016' && /requires a finite number/.test(error.message),
      value,
    )
  }
  // A non-finite value reached through a let is cloned to null, so the override
  // path and the `let`-bound direct path agree on `null`.
  assert.throws(
    () => compileProgram('let x = 0/0\nnoise(octaves: x).write(o0)'),
    (error) => error.code === 'S016' && /requires a finite number \(got null\)/.test(error.message),
  )
  assert.throws(
    () => compileProgram('let x = 0/0\npart p {\n  let k = 1\n  noise(octaves: k)\n}\nuse(p, k: x).write(o0)'),
    (error) => error.code === 'S016' && /requires a finite number \(got null\)/.test(error.message),
  )
})

// GAP-070 / GAP-087 edge cases around part overrides and prototype-named keys.

function catchError(fn) {
  try {
    fn()
  } catch (error) {
    return error
  }
  return assert.fail('expected the program to be rejected')
}

test('GAP-070 a part override keeps the 2^24 int boundary of the direct call', () => {
  const part = 'part q {\n  let n = 1\n  noise(octaves: n)\n}\n'
  for (const value of ['16777216', '-16777216']) {
    const expected = catchError(() => compileProgram(`noise(octaves: ${value}).write(o0)`))
    const actual = catchError(() => compileProgram(`${part}use(q, n: ${value}).write(o0)`))
    assert.equal(expected.code, 'S016', value)
    assert.equal(actual.code, 'S016', value)
    // Same verdict; the override reports the call inside the part body (line 5)
    // and the direct call its own line (line 3), with an identical tail.
    const tail = (error) => error.message.replace(/^.*?: /, '')
    assert.equal(tail(actual), tail(expected), value)
    assert.equal(actual.line, 5, value)
    assert.equal(expected.line, 3, value)
  }
  // 2^24 - 1 is still representable and clamps to the declared maximum.
  const inside = compileProgram(`${part}use(q, n: 16777215).write(o0)`)
  assert.equal(inside.chains[0].steps[0].params.octaves, 8)
  assert.deepEqual(inside.diagnostics.map((entry) => entry.code), ['S002'])
})

test('GAP-070 a part override beyond the boundary applies to the canonical parameter', () => {
  const reg = new EffectRegistry()
  reg.register(new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: { octaves: { type: 'int', default: 2, min: 1, max: 8 } },
    paramAliases: { depth: 'octaves' },
    passes: [{ kernel: 'points/tracer/main' }],
  }))
  const part = 'part q {\n  let n = 1\n  tracer(depth: n)\n}\n'
  const error = catchError(() => compileProgram(`${part}use(q, n: 16777216).write(o0)`, reg, 'points'))
  assert.equal(error.code, 'S016')
  assert.match(error.message, /'octaves' in tracer\(\)/)
  assert.ok(!/'depth'/.test(error.message))
  const inside = compileProgram(`${part}use(q, n: 16777215).write(o0)`, reg, 'points')
  assert.equal(inside.chains[0].steps[0].params.octaves, 8)
  assert.deepEqual(inside.diagnostics.map((entry) => entry.code), ['S007', 'S002'])
})

test('GAP-070 a string override never reaches a non-numeric parameter', () => {
  const part = 'part b {\n  let k = true\n  noise(wrap: k)\n}\n'
  for (const body of [part + 'use(b, k: "true").write(o0)', 'noise(wrap: "true").write(o0)']) {
    assert.throws(
      () => compileProgram(body),
      (error) => error.code === 'S001' && /boolean parameter 'wrap'/.test(error.message),
      body,
    )
  }
})

test('GAP-070 a part override rounds like the direct call at every numeric edge', () => {
  // The override travels through a let, the direct call does not; the rounding,
  // the -0 collapse and the range warning must still match exactly.
  const part = 'part q {\n  let n = 1\n  noise(octaves: n)\n}\n'
  for (const value of ['8.4', '8.5', '16777215.4', '-0']) {
    const direct = compileProgram(`noise(octaves: ${value}).write(o0)`)
    const override = compileProgram(`${part}use(q, n: ${value}).write(o0)`)
    assert.equal(override.chains[0].steps[0].params.octaves, direct.chains[0].steps[0].params.octaves, value)
    assert.deepEqual(override.diagnostics, direct.diagnostics, value)
  }
  // 8.5 rounds up past the declared maximum: the warning names the rounded
  // value and the clamped one, under the canonical parameter name.
  const rounded = compileProgram(`${part}use(q, n: 8.5).write(o0)`)
  assert.deepEqual(rounded.diagnostics.map((entry) => entry.message), [
    "Argument out of range for 'octaves' in noise() (got 9, clamped to 8)",
  ])
  // A negative zero is a legal number that lands on the minimum, never -0.
  const negativeZero = compileProgram(`${part}use(q, n: -0).write(o0)`)
  assert.equal(negativeZero.chains[0].steps[0].params.octaves, 1)
  assert.ok(!Object.is(negativeZero.chains[0].steps[0].params.octaves, -0))
})

test('GAP-070 an override just past the rounding boundary is still an S016', () => {
  // 2^24 - 1 is exact, but 2^24 - 0.5 rounds up to 2^24, which has no exact
  // float32 integer: the override must reject it like the direct call. On the
  // negative side Math.round(-16777215.5) is -16777215, so it stays legal.
  const part = 'part q {\n  let n = 1\n  noise(octaves: n)\n}\n'
  const direct = catchError(() => compileProgram('noise(octaves: 16777215.5).write(o0)'))
  const override = catchError(() => compileProgram(`${part}use(q, n: 16777215.5).write(o0)`))
  assert.equal(direct.code, 'S016')
  assert.equal(override.code, 'S016')
  assert.equal(override.message.replace(/^.*?: /, ''), direct.message.replace(/^.*?: /, ''))
  assert.match(override.message, /'octaves' in noise\(\)/)
  const negative = compileProgram(`${part}use(q, n: -16777215.5).write(o0)`)
  assert.equal(negative.chains[0].steps[0].params.octaves, 1)
  assert.deepEqual(negative.diagnostics.map((entry) => entry.code), ['S002'])
})

test('GAP-070 a non-finite override is rejected by the int guard, not coerced', () => {
  const part = 'part q {\n  let n = 1\n  noise(octaves: n)\n}\n'
  // A zero-division inside the part body reports the value itself; the same
  // expression as a use override is cloned through the let and reports null.
  const direct = catchError(() => compileProgram('noise(octaves: 0/0).write(o0)'))
  assert.equal(direct.code, 'S016')
  assert.match(direct.message, /requires a finite number \(got NaN\)/)
  for (const body of [`let z = 0/0\n${part}use(q, n: z).write(o0)`, `${part}use(q, n: 0/0).write(o0)`]) {
    const error = catchError(() => compileProgram(body))
    assert.equal(error.code, 'S016', body)
    assert.match(error.message, /requires a finite number \(got null\)/, body)
  }
})

test('GAP-070 an override of a part let is still validated after it is applied', () => {
  // The override replaces the let, so a value the let itself would have
  // accepted still has to pass the parameter guard at the call site.
  const part = 'part q {\n  let n = 1\n  noise(octaves: n)\n}\n'
  const ranged = compileProgram(`${part}use(q, n: 0).write(o0)`)
  assert.equal(ranged.chains[0].steps[0].params.octaves, 1)
  assert.deepEqual(ranged.diagnostics.map((entry) => entry.code), ['S002'])
  // An unknown override name is rejected by the part, not by the parameter.
  assert.throws(
    () => compileProgram(`${part}use(q, nope: 3).write(o0)`),
    (error) => error.code === 'S012' && error.message.includes("part 'q' has no let 'nope'"),
  )
  // A string override never becomes a number for an int parameter.
  assert.throws(
    () => compileProgram(`${part}use(q, n: "7").write(o0)`),
    (error) => error.code === 'S001' && /numeric parameter 'octaves'/.test(error.message),
  )
})

test('GAP-070 _seed accepts only the inclusive 32-bit range', () => {
  const part = 'part q {\n  let n = 1\n  noise(octaves: n)\n}\n'
  const seeded = compileProgram(`${part}use(q, n: 2, _seed: 4294967295).write(o0)`)
  assert.equal(seeded.chains[0].steps[0].params.octaves, 2)
  assert.deepEqual(seeded.diagnostics, [])
  for (const value of ['4294967296', '-1', '1.5', '"8"']) {
    assert.throws(
      () => compileProgram(`${part}use(q, n: 2, _seed: ${value}).write(o0)`),
      (error) => error.code === 'S012' && error.message.includes('_seed must be a whole number'),
      value,
    )
  }
})

test('GAP-087 a positional __proto__ parameter stays an own key', () => {
  const reg = new EffectRegistry()
  reg.register(new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: JSON.parse('{"__proto__":{"type":"float","default":0.5,"min":0,"max":1}}'),
    passes: [{ kernel: 'points/tracer/main' }],
  }))
  const compiled = compileProgram('tracer(0.75).write(o0)', reg, 'points')
  const params = compiled.chains[0].steps[0].params
  assert.ok(Object.hasOwn(params, '__proto__'))
  assert.equal(Object.getOwnPropertyDescriptor(params, '__proto__').value, 0.75)
  assert.equal(Object.getPrototypeOf(params), Object.prototype)
  assert.deepEqual(compiled.diagnostics, [])
  // The positional path clamps through the same range guard.
  const clamped = compileProgram('tracer(2).write(o0)', reg, 'points')
  assert.equal(Object.getOwnPropertyDescriptor(clamped.chains[0].steps[0].params, '__proto__').value, 1)
  assert.equal(Object.prototype.threw, undefined)
})
