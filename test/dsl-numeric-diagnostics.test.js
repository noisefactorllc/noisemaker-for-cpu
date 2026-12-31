import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body) {
  const source = `search synth, filter, mixer\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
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

// GAP-069 fail-first regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, parameter, path] of [
  ['direct float unknown namespace', 'noise(scaleX: foo.bar).write(o0)', 'scaleX', 'foo.bar'],
  ['direct float unknown member on known enum', 'noise(scaleX: oscKind.nope).write(o0)', 'scaleX', 'oscKind.nope'],
  ['direct int unknown namespace', 'noise(octaves: foo.bar).write(o0)', 'octaves', 'foo.bar'],
  ['direct int unknown member on known enum', 'noise(octaves: oscKind.nope).write(o0)', 'octaves', 'oscKind.nope'],
  ['direct filter float unknown namespace', 'noise().tint(alpha: foo.bar).write(o0)', 'alpha', 'foo.bar'],
  ['positional float unknown namespace', 'noise(1, 2, foo.bar).write(o0)', 'scaleX', 'foo.bar'],
  ['positional int unknown member', 'noise(1, oscKind.nope).write(o0)', 'octaves', 'oscKind.nope'],
  ['mixed positional and named int unknown namespace', 'noise(1, foo.bar, scaleX: 50).write(o0)', 'octaves', 'foo.bar'],
  ['let-bound float unknown namespace', 'let k = foo.bar\nnoise(scaleX: k).write(o0)', 'scaleX', 'foo.bar'],
  ['let-bound int unknown member', 'let k = oscKind.nope\nnoise(octaves: k).write(o0)', 'octaves', 'oscKind.nope'],
  ['let-bound positional float unknown namespace', 'let k = foo.bar\nnoise(1, 2, k).write(o0)', 'scaleX', 'foo.bar'],
  ['let-bound pick unknown namespace', 'let a = foo.bar\nlet b = pick(a, baz.qux)\nnoise(scaleX: b).write(o0)', 'scaleX', 'foo.bar'],
  ['partial declaration unknown namespace', 'let n = noise(scaleX: foo.bar)\nn().write(o0)', 'scaleX', 'foo.bar'],
  ['partial call unknown namespace', 'let n = noise()\nn(scaleX: foo.bar).write(o0)', 'scaleX', 'foo.bar'],
  ['inline chain unknown namespace', 'noise().blendMode(tex: noise(scaleX: foo.bar)).write(o0)', 'scaleX', 'foo.bar'],
  ['unary plus unknown namespace', 'noise(scaleX: +foo.bar).write(o0)', 'scaleX', 'foo.bar'],
]) {
  test(`GAP-069 unresolved enum path (${label}) reports S001`, () => {
    assertAuthorityError(body, 'S001', `Cannot resolve enum value for '${parameter}': '${path}'`)
  })
}

for (const [label, body, parameter] of [
  ['direct float enum-like string', 'noise(scaleX: "oscKind.sine").write(o0)', 'scaleX'],
  ['direct float boolean-like string', 'noise(scaleX: "true").write(o0)', 'scaleX'],
  ['direct int numeric string', 'noise(octaves: "3").write(o0)', 'octaves'],
  ['direct filter float numeric string', 'noise().tint(alpha: "0.5").write(o0)', 'alpha'],
  ['direct choice-bearing int matching choice string', 'noise(colorMode: "rgb").write(o0)', 'colorMode'],
  ['direct choice-bearing int unknown string', 'noise(colorMode: "nope").write(o0)', 'colorMode'],
  ['direct choice-bearing float matching choice string', 'noise().palette(rotation: "fwd").write(o0)', 'rotation'],
  ['positional float string', 'noise(1, 2, "75").write(o0)', 'scaleX'],
  ['positional int string', 'noise(1, "2").write(o0)', 'octaves'],
  ['let-bound float string', 'let s = "oscKind.sine"\nnoise(scaleX: s).write(o0)', 'scaleX'],
  ['let-bound int string', 'let s = "3"\nnoise(octaves: s).write(o0)', 'octaves'],
  ['let-bound choice-bearing int string', 'let s = "rgb"\nnoise(colorMode: s).write(o0)', 'colorMode'],
  ['let-bound positional float string', 'let s = "75"\nnoise(1, 2, s).write(o0)', 'scaleX'],
  ['let-bound pick float string', 'let s = "oscKind.sine"\nlet p = pick(s, "oscKind.tri")\nnoise(scaleX: p).write(o0)', 'scaleX'],
  ['pick choice-bearing string options', 'noise(colorMode: pick("rgb", "mono")).write(o0)', 'colorMode'],
  ['pick selects quoted string over bare choice', 'noise(colorMode: pick("rgb", mono)).write(o0)', 'colorMode'],
  ['pick selects quoted string over same-named bare choice', 'noise(colorMode: pick("rgb", rgb)).write(o0)', 'colorMode'],
  ['let-bound pick selects quoted string over valid enum', 'let k = pick("3", oscKind.tri)\nnoise(scaleX: k).write(o0)', 'scaleX'],
  ['unary plus quoted string', 'noise(scaleX: +"oscKind.sine").write(o0)', 'scaleX'],
  ['partial declaration float string', 'let n = noise(scaleX: "50")\nn().write(o0)', 'scaleX'],
  ['partial declaration choice-bearing string', 'let n = noise(colorMode: "rgb")\nn().write(o0)', 'colorMode'],
]) {
  test(`GAP-069 string literal (${label}) reports S001`, () => {
    assertAuthorityError(
      body,
      'S001',
      `String literal not allowed for numeric parameter '${parameter}' - strings are only valid for type: "string" parameters`,
    )
  })
}

test('GAP-069 controls: valid enums, bare choices, choice unresolved paths, S003, duplicate keywords, and direct API remain unchanged', () => {
  assertAuthorityError('noise(colorMode: foo.bar).write(o0)', 'S001', "Cannot resolve enum value for 'colorMode': 'foo.bar'")
  assertAuthorityError('noise(scaleX: zzz).write(o0)', 'S003', "Variable used before assignment: 'zzz'")

  assert.equal(compileProgram('noise(colorMode: rgb).write(o0)').chains[0].steps[0].params.colorMode, 1)
  assert.equal(compileProgram('noise().palette(rotation: fwd).write(o0)').chains[0].steps[1].params.rotation, 1)
  assert.equal(compileProgram('noise(scaleX: oscKind.tri).write(o0)').chains[0].steps[0].params.scaleX, 1)
  assert.equal(compileProgram('noise(octaves: oscKind.tri).write(o0)').chains[0].steps[0].params.octaves, 1)
  assert.equal(compileProgram('noise(scaleX: foo.bar, scaleX: 50).write(o0)').chains[0].steps[0].params.scaleX, 50)
  assert.equal(compileProgram('noise(scaleX: "oscKind.sine", scaleX: 50).write(o0)').chains[0].steps[0].params.scaleX, 50)
  assert.doesNotThrow(() => compileProgram('noise(colorMode: pick(rgb, mono)).write(o0)'))
  assert.equal(compileProgram('noise(colorMode: pick(mono, "rgb")).write(o0)').chains[0].steps[0].params.colorMode, 0)
  assert.equal(compileProgram('noise(colorMode: pick(rgb, "rgb")).write(o0)').chains[0].steps[0].params.colorMode, 1)
  assert.equal(compileProgram('let k = pick(oscKind.tri, "3")\nnoise(scaleX: k).write(o0)').chains[0].steps[0].params.scaleX, 1)

  const definition = registry.resolve('noise', ['synth'])
  assert.throws(() => definition.normalizeArguments([{ name: 'scaleX', value: 'oscKind.sine' }]), /must be a finite number/)
  assert.throws(() => definition.normalizeArguments([{ name: 'octaves', value: '3' }]), /must be an integer/)
  assert.equal(definition.normalizeArguments([{ name: 'colorMode', value: 'rgb' }]).colorMode, 1)
  assert.throws(() => definition.normalizeArguments([{ name: 'colorMode', value: 'nope' }]), /must be one of mono, rgb/)
})

test('GAP-069 S016 non-finite int location points at the offending argument on a later line', () => {
  assert.throws(
    () => compileProgram('noise(scaleX: 50,\n  octaves: 0 / 0).write(o0)'),
    (error) => {
      assert.equal(error.code, 'S016')
      assert.equal(error.message, `${error.sourceName}:4:12: Integer parameter 'octaves' in noise() requires a finite number (got NaN)`)
      return true
    },
  )
})

test('GAP-069 S002 clamps a rounded out-of-range int positional argument', () => {
  // Rounds to 10, which is outside max 8, so the clamp warns.
  const compiled = compileProgram('noise(1, 9.5).write(o0)')
  assert.equal(compiled.chains[0].steps[0].params.octaves, 8)
  assert.deepEqual(compiled.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'octaves' in noise() (got 10, clamped to 8)",
  }])
})

test('GAP-069 S002 clamp keys off the pre-clamp rounded value, not the position', () => {
  // 2.5 rounds to 3, inside [1, 8]: an in-range positional emits no S002.
  const compiled = compileProgram('noise(1, 2.5).write(o0)')
  assert.equal(compiled.chains[0].steps[0].params.octaves, 3)
  assert.deepEqual(compiled.diagnostics, [])
})

test('GAP-069 S002 clamps a low positional int up to min', () => {
  const compiled = compileProgram('noise(1, -500).write(o0)')
  assert.equal(compiled.chains[0].steps[0].params.octaves, 1)
  assert.deepEqual(compiled.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'octaves' in noise() (got -500, clamped to 1)",
  }])
})

test('GAP-069 S002 clamp warning uses the rounded value for a let-bound int', () => {
  const compiled = compileProgram('let k = 9.5\nnoise(1, k).write(o0)')
  assert.equal(compiled.chains[0].steps[0].params.octaves, 8)
  assert.deepEqual(compiled.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'octaves' in noise() (got 10, clamped to 8)",
  }])
})

test('GAP-069 S016 positional int location points at the offending argument', () => {
  assert.throws(
    () => compileProgram('noise(1, 0 / 0).write(o0)'),
    (error) => {
      assert.equal(error.code, 'S016')
      assert.equal(error.message, `${error.sourceName}:3:10: Integer parameter 'octaves' in noise() requires a finite number (got NaN)`)
      return true
    },
  )
})

test('GAP-069 S002 int window is closed: its own bounds are silent, half a step past them warns', () => {
  // Both edges of noise()'s declared octaves window [1, 8] pass unchanged.
  for (const edge of [1, 8]) {
    const compiled = compileProgram(`noise(octaves: ${edge}).write(o0)`)
    assert.equal(compiled.chains[0].steps[0].params.octaves, edge)
    assert.deepEqual(compiled.diagnostics, [])
  }
  // A half-step inside rounds onto the edge with no warning; a half-step past
  // it rounds out and reports the rounded value it clamped from.
  assert.deepEqual(compileProgram('noise(octaves: 7.5).write(o0)').diagnostics, [])
  assert.deepEqual(compileProgram('noise(octaves: 8.5).write(o0)').diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'octaves' in noise() (got 9, clamped to 8)",
  }])
  // A let-cloned int is JSON-normalized to null before the finite check, so it
  // reaches S016 as `got null` at the argument's own column, while the same
  // expression inline keeps its Infinity.
  for (const [body, line, got] of [
    ['let k = 0 / 0\nnoise(octaves: k).write(o0)', 4, 'null'],
    ['noise(octaves: 1 / 0).write(o0)', 3, 'Infinity'],
  ]) {
    assert.throws(
      () => compileProgram(body),
      (error) => {
        assert.equal(error.code, 'S016', body)
        assert.equal(error.line, line, body)
        assert.equal(error.column, 16, body)
        assert.equal(
          error.message,
          `<dsl>:${line}:16: Integer parameter 'octaves' in noise() requires a finite number (got ${got})`,
          body,
        )
        return true
      },
    )
  }
})
