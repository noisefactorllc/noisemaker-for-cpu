import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, synth3d, filter, mixer, render') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function s010(id) {
  return {
    code: 'S010',
    severity: 'warning',
    message: `Duplicate _id: "${id}": another element, compiled before this one, keeps it`,
  }
}

function s014(message) {
  return {
    code: 'S014',
    severity: 'warning',
    message,
  }
}

// GAP-085 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, expected] of [
  ['duplicate _id across two chains', 'noise(_id: "a").write(o0)\nnoise(_id: "a").write(o1)', [s010('a')]],
  ['duplicate _id in the same chain', 'noise(_id: "a").blur(_id: "a").write(o0)', [s010('a')]],
  ['duplicate _id on write steps', 'noise(_id: "n").write(o1, _id: "w")\nread(_id: "r", tex: o1).invert(_id: "i").write(o0, _id: "w")', [s010('w')]],
  ['duplicate _id across effect and read', 'noise(_id: "a").write(o1)\nread(o1, _id: "a").write(o0)', [s010('a')]],
  ['duplicate _id on write3d steps', 'noise3d().write3d(vol0, geo0, _id: "w").write3d(vol1, geo1, _id: "w").render3d().write(o0)', [s010('w')]],
  ['duplicate _id across effect and read3d', 'noise3d(_id: "a").write3d(vol0, geo0)\nread3d(vol0, geo0, _id: "a").render3d().write(o0)', [s010('a')]],
  ['duplicate _id across outer and inline chain', 'noise(_id: "a").blendMode(tex: noise(_id: "a")).write(o0)', [s010('a')]],
  ['duplicate _id inside subchain', 'noise(_id: "a").subchain(id: "s") { .invert(_id: "a") }.write(o0)', [s010('a')]],
  ['duplicate _id on three elements emits two warnings', 'noise(_id: "a").write(o0)\nnoise(_id: "a").write(o1)\nnoise(_id: "a").write(o2)', [s010('a'), s010('a')]],
  ['duplicate _id on partial call sites', 'let n = noise()\nn(_id: "a").write(o0)\nn(_id: "a").write(o1)', [s010('a')]],
  ['duplicate _id inside one part use', 'part p {\n  noise(_id: "a").invert(_id: "a")\n}\nuse(p, _id: "u1").write(o0)', [s010('a')]],
  ['duplicate _id inside nested part use same scope', 'part inner {\n  noise(_id: "a").invert(_id: "a")\n}\npart outer {\n  use(inner, _id: "in1")\n}\nuse(outer, _id: "out1").write(o0)', [s010('a')]],
  ['duplicate _id with taken maybe(1) block', 'maybe(1) {\n  noise(_id: "a").write(o0)\n}\nnoise(_id: "a").write(o1)', [s010('a')]],
  ['duplicate _id with taken maybe(1) tail', 'noise(_id: "a").maybe(1) { .invert(_id: "a") }.write(o0)', [s010('a')]],
  ['duplicate _id across if/else branches', 'if (true) {\n  noise(_id: "a").write(o0)\n} else {\n  noise(_id: "a").write(o1)\n}', [s010('a')]],
  ['multi-id S010 ordering follows first-occurrence group order', 'noise(_id: "b").write(o0)\nnoise(_id: "a").write(o1)\nnoise(_id: "a").write(o2)\nnoise(_id: "b").write(o3)', [s010('b'), s010('a')]],
  ['S014 compile-time warning precedes settled S010 warning', 'noise(_id: "a").write(o0)\nnoise(_id: "a").write(o1)\nnoise().write(o2)\nnoise(_id: "noise_3").write(o3)', [s014("'noise_3' is another element's _id:, so this element draws as 'noise_3''"), s010('a')]],
]) {
  test(`GAP-085 S010 (${label})`, () => {
    const compiled = compileProgram(body)
    assert.deepEqual(compiled.diagnostics, expected)
  })
}

for (const [label, body, expected] of [
  ['occurrence collides with later _id', 'noise().write(o0)\nnoise(_id: "noise_1").write(o1)', [s014("'noise_1' is another element's _id:, so this element draws as 'noise_1''")]],
  ['occurrence collides with earlier _id', 'noise(_id: "noise_2").write(o0)\nnoise().write(o1)', [s014("'noise_2' is another element's _id:, so this element draws as 'noise_2''")]],
  ['occurrence collides with earlier given name', 'noise(_id: "noise_1").write(o0)\nnoise().write(o1)\nnoise(_id: "noise_2").write(o2)', [s014("'noise_2' is another element's _id:, so this element draws as 'noise_2''")]],
  ['partial explicit _id collides with body occurrence', 'let n = noise(_id: "noise_2")\nnoise().write(o0)\nn().write(o1)', [s014("'noise_2' is another element's _id:, so this element draws as 'noise_2''")]],
  ['use occurrence collides with later use _id', 'part p {\n  noise()\n}\nuse(p).write(o0)\nuse(p, _id: "use_1").write(o1)', [s014("'use_1' is another element's _id:, so this element draws as 'use_1''")]],
  ['occurrence collides with _id inside untaken maybe(0)', 'maybe(0) {\n  noise(_id: "noise_2").write(o0)\n}\nnoise().write(o1)', [s014("'noise_2' is another element's _id:, so this element draws as 'noise_2''")]],
  ['let call-site _id collides with let own name', 'let n = noise()\nn(_id: "noise_1").write(o0)', [s014("'noise_1' is the let's own name for an element, so this element draws as 'noise_1''")]],
  ['let call-site S014 deduplicates across repeated part uses', 'part p {\n  let n = noise()\n  n(_id: "noise_1").write(o0)\n}\nuse(p, _id: "u1")\nuse(p, _id: "u2")', [s014("'noise_1' is the let's own name for an element, so this element draws as 'noise_1''")]],
  ['part use override chain internal _id collision emits S014', 'part p {\n  let x = 1\n  solid().blendMode(tex: x).write(o0)\n}\nuse(p, _id: "u1", x: noise().invert(_id: "noise_1"))', [s014("'noise_1' is another element's _id: in this let, so this element draws as 'noise_1''")]],
  ['nested part use override chain S014 deduplicates across repeated outer uses', 'part p {\n  let x = 1\n  .blendMode(tex: x)\n}\npart q {\n  .use(p, _id: "u1", x: noise().invert(_id: "noise_1"))\n}\nsolid().use(q, _id: "q1").write(o0)\nsolid().use(q, _id: "q2").write(o1)', [s014("'noise_1' is another element's _id: in this let, so this element draws as 'noise_1''")]],
]) {
  test(`GAP-085 S014 (${label})`, () => {
    const compiled = compileProgram(body)
    assert.deepEqual(compiled.diagnostics, expected)
  })
}

for (const [label, body, expectedId] of [
  ['direct let partial _id reused', 'let n = noise(_id: "a")\nn().write(o0)\nn().write(o1)', 'a'],
  ['nested inline chain _id in let partial reused', 'let n = blendMode(tex: noise(_id: "x"))\nsolid().n(_id: "p").write(o0)\nsolid().n(_id: "q").write(o1)', 'x'],
  ['chained let partial _id reused', 'let a = noise(_id: "x")\nlet b = a()\nb().write(o0)\na().write(o1)', 'x'],
  ['pick let value _id reused', 'let v = pick(noise(_id: "x"), noise(_id: "y"))\nsolid().blendMode(tex: v).write(o0)\nsolid().blendMode(tex: v).write(o1)', 'x'],
  ['outer let _id reused across two part uses', 'let n = noise(_id: "a")\npart p {\n  n().write(o0)\n}\nuse(p, _id: "u1")\nuse(p, _id: "u2")', 'a'],
]) {
  test(`GAP-085 S011 (${label})`, () => {
    assert.throws(
      () => compileProgram(body),
      (error) => error.code === 'S011' && error.message.endsWith(`: _id: "${expectedId}" is in a 'let' value used more than once, so its uses would share one id`),
    )
  })
}

for (const [label, body, expectedSuffix] of [
  ['numeric _id on effect', 'noise(_id: 5).write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['digit-leading _id on effect', 'noise(_id: "9bad").write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['hyphenated _id on effect', 'noise(_id: "a-b").write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['underscore-leading _id on effect', 'noise(_id: "_a").write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['empty _id on effect', 'noise(_id: "").write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['numeric _id on use()', 'part p {\n  noise()\n}\nuse(p, _id: 5).write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['digit-leading _id on use()', 'part p {\n  noise()\n}\nuse(p, _id: "9bad").write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['_id inside part without use _id', 'part p {\n  noise(_id: "a")\n}\nuse(p).write(o0)', ": an _id: inside a part needs an _id: on every use of that part: 'noise'"],
  ['_id inside nested part without outer use _id', 'part inner {\n  noise(_id: "a")\n}\npart outer {\n  use(inner, _id: "in1")\n}\nuse(outer).write(o0)', ": an _id: inside a part needs an _id: on every use of that part: 'noise'"],
]) {
  test(`GAP-085 S001 (${label})`, () => {
    assert.throws(
      () => compileProgram(body),
      (error) => error.code === 'S001' && error.message.endsWith(expectedSuffix),
    )
  })
}

test('GAP-085 S011 part-local let _id does not leak across separate part uses', () => {
  const compiled = compileProgram('part p {\n  let n = noise(_id: "a")\n  n().write(o0)\n}\nuse(p, _id: "u1")\nuse(p, _id: "u2")')
  assert.deepEqual(compiled.diagnostics, [])
})

test('GAP-085 controls: distinct scopes, untaken maybe branches, and unique _id values produce no diagnostics', () => {
  for (const body of [
    'noise(_id: "a").write(o1, _id: "w1")\nread(o1, _id: "r1").invert(_id: "b").write(o0, _id: "w2")',
    'maybe(0) {\n  noise(_id: "a").write(o0)\n}\nnoise(_id: "a").write(o1)',
    'noise(_id: "a").maybe(0) { .invert(_id: "a") }.write(o0)',
    'part p {\n  noise(_id: "a")\n}\nuse(p, _id: "u1").write(o0)\nuse(p, _id: "u2").write(o1)',
    'part p {\n  noise(_id: "a")\n}\nnoise(_id: "a").write(o0)\nuse(p, _id: "u1").write(o1)',
    'part p {\n  noise(_id: "a")\n}\nuse(p, _id: "u1").write(o0)\nuse(p, _id: "u1").write(o1)',
    'part inner {\n  noise(_id: "a")\n}\npart outer {\n  use(inner, _id: "in1")\n}\nuse(outer, _id: "out1").write(o0)\nuse(outer, _id: "out2").write(o1)',
  ]) {
    assert.deepEqual(compileProgram(body).diagnostics, [], body)
  }
})
