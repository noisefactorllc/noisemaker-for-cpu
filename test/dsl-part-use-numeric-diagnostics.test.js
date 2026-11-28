import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body) {
  const source = `search synth, filter\nseed 3\n${body}\nrender(o0)`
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
